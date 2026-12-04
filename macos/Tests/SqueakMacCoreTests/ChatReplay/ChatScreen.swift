import Foundation
@testable import SqueakMacCore

/// A stream the test controls: what the host sends is pushed in with `send`, the host dropping the connection is `drop`.
/// Every open is recorded, and replays what a real stream opened at those seqs would (`FakeNativeHost.replayFrames`).
final class StreamFeed: @unchecked Sendable {
    struct Open: Equatable, Sendable { var after: Int; var timelineAfter: Int }

    private let lock = NSLock()
    private var continuation: AsyncStream<NativeEvent>.Continuation?
    private var _opened: [Open] = []
    private var _replayed = 0
    private let replay: @Sendable (Int, Int) -> [NativeEvent]

    init(replay: @escaping @Sendable (Int, Int) -> [NativeEvent] = { _, _ in [] }) { self.replay = replay }

    var opened: [Open] { lock.withLock { _opened } }
    /// How many frames the opens replayed in all.
    var replayed: Int { lock.withLock { _replayed } }
    var isOpen: Bool { lock.withLock { continuation != nil } }

    func open(after: Int, timelineAfter: Int) -> AsyncStream<NativeEvent> {
        AsyncStream { c in
            let frames = replay(after, timelineAfter)
            for e in frames { c.yield(e) }
            lock.withLock { _replayed += frames.count; continuation = c; _opened.append(Open(after: after, timelineAfter: timelineAfter)) }
            c.onTermination = { [weak self] _ in self?.lock.withLock { self?.continuation = nil } }
        }
    }

    /// The host sends a frame (lost when no stream is open: the connection is down).
    func send(_ e: NativeEvent) { lock.withLock { continuation }?.yield(e) }

    /// The host closes the connection.
    func drop() {
        let c = lock.withLock { () -> AsyncStream<NativeEvent>.Continuation? in defer { continuation = nil }; return continuation }
        c?.finish()
    }
}

/// `ChatLive`'s source in tests: the real adapter and host client over the scripted host for everything but the stream,
/// which is the test's `StreamFeed`.
struct ScriptedLiveSource: ChatLiveSource {
    let inner: NativeChatLiveSource
    let feed: StreamFeed

    func events(after: Int, timelineAfter: Int) -> AsyncStream<NativeEvent> { feed.open(after: after, timelineAfter: timelineAfter) }
    func session() async throws -> NativeSession { try await inner.session() }
    func newestSeq() async -> Int { await inner.newestSeq() }
    func openRequests() async throws -> [NativeRequest] { try await inner.openRequests() }
    func pending() async throws -> [NativePendingItem] { try await inner.pending() }
    func warm() async { await inner.warm() }
}

/// A clock that tells the manual clock's time and sleeps without waiting: the sync's details and retries run at once
/// while the test alone moves the time the chat's tickers and the queue read.
struct InstantSleepClock: BrokerClock {
    let base: ManualClock
    func now() -> Date { base.now() }
    func sleep(for duration: Duration) async throws {
        try Task.checkCancellation()
        await Task.yield()
    }
}

/// The lines `ChatLive` logs (timings), kept for a test to read.
final class LogBox: @unchecked Sendable {
    private let lock = NSLock()
    private var _lines: [String] = []
    var lines: [String] { lock.withLock { _lines } }
    func add(_ s: String) { lock.withLock { _lines.append(s) } }
}

/// Lets the main actor run until `done` holds (or gives up after a generous number of turns): the host fake answers at
/// once, so what is waited for is only tasks taking their turn.
@MainActor
func waitUntil(_ limit: Int = 20_000, _ done: () -> Bool) async -> Bool {
    for n in 0..<limit {
        if done() { return true }
        if n % 200 == 199 { try? await Task.sleep(for: .milliseconds(1)) } else { await Task.yield() }
    }
    return done()
}

/// What the Mac's open native chat shows, built from the real model layer the app uses, fed by a `FakeNativeHost`:
/// `NativeHostClient` decoding, `NativeAdapter`, `Broker` (over an encrypted cache and draft store, with an injected clock),
/// and the real `ChatLive` + `ChatSync` following the chat over a stream the test controls. What `ChatLive` and `ChatSync`
/// say is read straight from them; the rest is the same Core types the views read (`ChatDock`, `TurnFolding`, `ChatFeed`).
///
/// The one thing kept by hand is the person's press (`send`, `answerCard`, `stop`): `AppModel.send` is in the executable
/// target, which tests cannot import; it uses `PressLedger`, `OptimisticWork` and `DraftPolicy` and the harness calls the same.
@MainActor
final class ChatScreen {
    let clock: ManualClock
    let host: FakeNativeHost
    let chatId: String
    let agent: String
    let adapter: NativeAdapter
    let hostClient: NativeHostClient
    let broker: Broker
    let cache: EncryptedCache
    let drafts: DraftStore
    let key: SessionKey
    let timelineCache: ChatTimelineCache
    let feed: StreamFeed
    let log = LogBox()

    /// The chat being followed; nil until `open`.
    private(set) var live: ChatLive?
    private var run: Task<Void, Never>?
    private var pressLedger = PressLedger()
    /// How many times `ChatLive` asked the broker for a refresh.
    private(set) var nudges = 0

    var optimistic: OptimisticWork?
    var draft = ""
    /// Pictures waiting in the composer (the app's `ImageTray`, per chat; only its count matters here).
    var tray: [String] = []
    var catalog: [HostSession] = []
    var lastSendResult: SendResult?

    init(
        host: FakeNativeHost, clock: ManualClock, chatId: String = "c1", agent: String = "claude", cache: EncryptedCache,
        timelineCache: ChatTimelineCache = ChatTimelineCache(), daemonDown: Bool = false
    ) {
        self.agent = agent
        self.host = host
        self.clock = clock
        self.chatId = chatId
        self.cache = cache
        self.timelineCache = timelineCache
        drafts = DraftStore(cache: cache)
        let client = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: host, tokenProvider: { "tok" }, sendRetryDelays: [0, 0])
        hostClient = client
        var adapters: [any HostAdapter] = []
        if daemonDown {
            let daemon = DaemonClient(baseURL: URL(string: "http://127.0.0.1:8477")!, transport: DownTransport(), tokenProvider: { "tok" })
            let native = NativeAdapter(host: client, daemon: daemon)
            adapter = native
            adapters = [native, DaemonAdapter(client: daemon)]
        } else {
            adapter = NativeAdapter(host: client)
            adapters = [adapter]
        }
        broker = Broker(adapters: adapters, clock: clock, cache: cache, draftStore: DraftStore(cache: cache))
        key = SessionKey(provider: "\(agent)-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + chatId)
        feed = StreamFeed(replay: { [host, chatId] after, timelineAfter in
            host.replayFrames(chatId, after: after, timelineAfter: timelineAfter)
        })
    }

    /// A new app run over the same cache: nothing in memory (the timeline cache included), the host as it is.
    func relaunched() -> ChatScreen { ChatScreen(host: host, clock: clock, chatId: chatId, agent: agent, cache: cache) }

    /// The same app run opening the chat again: the timeline this Mac held is painted at once.
    func reopened() -> ChatScreen { ChatScreen(host: host, clock: clock, chatId: chatId, agent: agent, cache: cache, timelineCache: timelineCache) }

    // MARK: Opening

    /// The app starts: the cache is read, the catalog discovered (`AppModel.start`).
    func launch() async {
        await broker.restoreFromCache()
        await broker.refresh()
        catalog = await broker.sessions()
    }

    /// The chat is selected: its draft is read and what this Mac held of its timeline is painted, before any read of the host.
    func paintCached() async {
        draft = await broker.draft(for: key) ?? ""
        await broker.setFocused(key)
    }

    /// The chat's view appears: `ChatLive` follows it (the app's `runNativeChat`) until `leave`.
    func open() async {
        await paintCached()
        adapter.invalidateRows(hostId: chatId)
        let session = self.session
        let sync = ChatSync(
            key: key, source: NativeChatSyncSource(adapter: adapter, host: hostClient, session: session),
            clock: InstantSleepClock(base: clock), cache: timelineCache)
        let live = ChatLive(
            key: key, agent: agent == "codex" ? "Codex" : "Claude",
            source: ScriptedLiveSource(inner: NativeChatLiveSource(adapter: adapter, host: hostClient, session: session), feed: feed),
            sync: sync, clock: clock, log: { [log] in log.add($0) })
        live.onChange = { [weak self] change in
            guard let self else { return }
            switch change {
            case .observe(.message(let seq, let role)): note { $0.observe(message: seq, role: role) }
            case .observe(.status(let state)): note { $0.observe(status: state) }
            case .nudgeBroker: nudges += 1
            default: break
            }
        }
        self.live = live
        run = Task { await live.run() }
        _ = await waitUntil { !feed.opened.isEmpty && clock.sleeping >= 1 }
        // What the stream replays on opening (rows, status, requests, timeline) is handled before the chat is "open".
        _ = await waitUntil { live.eventsHandled >= feed.replayed }
        await live.sync.settled()
        await settle()
    }

    /// Leaving the chat saves the draft (`AppModel.select`); its following ends.
    func leave() async {
        await broker.setDraft(draft, for: key)
        await broker.setFocused(nil)
        live?.close()
        run?.cancel()
        await run?.value
    }

    var session: HostSession { catalog.first { $0.key == key } ?? NativeAdapter.started(NativeSession(id: chatId)) }

    // MARK: What `ChatLive` holds

    var info: NativeSession? { live?.info }
    var card: NativeCard? { live?.card }
    var pending: NativePendingStack { live?.pending ?? NativePendingStack() }

    /// The host's record of the chat read again (what the Mac's session poll does between status events).
    func refreshInfo() async {
        if let read = try? await adapter.info(for: session) { live?.adopt(info: read) }
    }

    private var shown: TimelinePresentation {
        guard let live else { return TimelinePresentation(timelineCache[key] ?? TurnTimeline(), now: clock.now()) }
        return live.sync.presentation(now: clock.now())
    }
    var messages: [ChatMessage] { shown.messages }
    var activity: [ActivityStep] { shown.activity }
    var turnWork: [String: [ActivityStep]] { shown.turnWork }
    var timeline: TurnTimeline { live?.sync.timeline ?? timelineCache[key] ?? TurnTimeline() }

    // MARK: Host events

    /// What the host just did has been streamed (each call that wrote a row, status or pending item queued its frames):
    /// delivers everything it streamed since the last delivery, in the order it wrote it, and waits until `ChatLive`
    /// has handled it all. The arguments are those calls' results; they are not delivered a second time.
    func deliver(_ done: NativeEvent...) async {
        await flush()
        await settle()
    }

    /// Streams to the Mac what the host wrote since the last delivery, and waits for it to be handled.
    func flush() async {
        guard let live else { return }
        let frames = host.takeStreamed()
        let target = live.eventsHandled + frames.count
        for f in frames { feed.send(f) }
        _ = await waitUntil { live.eventsHandled >= target }
        await live.sync.settled()
    }

    /// The refresh a burst of events asks of the broker, and the time it takes.
    func settle() async {
        clock.advance(0.2)
        await broker.refresh()
        catalog = await broker.sessions()
    }

    private func note(_ change: (inout OptimisticWork) -> Void) {
        guard var work = optimistic else { return }
        change(&work)
        optimistic = work.isStarted ? work : nil
    }

    // MARK: The person (mirrors AppModel.send / nativeCardAction / nativeInterrupt)

    var liveState: SessionState {
        guard let optimistic else { return session.state }
        return optimistic.resolve(host: session.state, now: clock.now())
    }

    @discardableResult
    func send(_ text: String, mode: SendMode = .queue, answering: Bool = false, clearsDraft requested: Bool = true) async -> SendResult? {
        guard let live else { return nil }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let clearsDraft = DraftPolicy.clearsDraft(answering: answering, requested: requested)
        if clearsDraft { draft = "" }
        let turn = answering ? await broker.currentTurnId(for: key) : nil
        let midTurn = liveState == .working
        if !midTurn {
            var work = optimistic?.isStarted == true ? optimistic! : OptimisticWork()
            work.begin(at: clock.now(), baselineSeq: live.lastSeq, answeringBlocked: session.state == .blocked)
            optimistic = work
        }
        live.sendPressed()
        clock.advance(0.05)  // the press and the host's first word are never the same instant
        let plan = pressLedger.press(
            PressLedger.Context(
                mode: mode, midTurn: midTurn, isOpenSqueakChat: true, onTimeline: true, addonHostWorking: false, clearsDraft: clearsDraft))
        live.sync.sendPressed(nonce: plan.nonce, text: trimmed, midTurn: midTurn, steer: mode == .steer)
        let result = await broker.send(
            trimmed, to: key, clientId: plan.nonce, mode: mode, answersTurn: turn, echoes: plan.echoes, keepsDraft: !clearsDraft)
        lastSendResult = result
        let settled = pressLedger.settle(plan.nonce, result)
        if settled.endsWorking { optimistic = nil }
        if let why = settled.timelineFailure { live.sync.sendFailed(nonce: plan.nonce, reason: why) }
        if settled.restoresDraft, draft.isEmpty { draft = text }
        // What the host streamed because of the send (its turn, `working`, a pending item) reaches the Mac's stream.
        await flush()
        await settle()
        return result
    }

    /// Time passes with nothing from the host: the ticker runs for each second that went by (and speaks, when the watchdog does).
    func tick(_ seconds: TimeInterval = 1) async {
        for _ in 0..<max(1, Int(seconds)) {
            clock.advance(1)
            // The ticker has done what that second asked of it once it sleeps again.
            _ = await waitUntil(5_000) { clock.sleeping >= 1 || live == nil }
        }
        await flush()
    }

    /// A press on the option of an open question card (`nativeAnswer` -> `nativeCardAction`): the host is told, the chat reads
    /// working at once, the card goes.
    func answerCard(option: String) async {
        guard let card = live?.card, let live else { return }
        let answers = NativeJSON.object(["q0": .string(option)])
        let r = await adapter.respond(requestId: card.id, allow: true, message: nil, answers: answers)
        if case .done = r {
            var work = optimistic?.isStarted == true ? optimistic! : OptimisticWork()
            work.begin(at: clock.now(), baselineSeq: live.lastSeq, answeringBlocked: true)
            optimistic = work
            live.clearCard()
        }
    }

    func stop() async {
        let r = await adapter.interrupt(session)
        if case .done = r { optimistic = nil }
    }

    // MARK: What the person sees

    var dock: ChatDock.Resolved {
        ChatDock.resolve(
            drawnState: liveState, messages: shownMessages, awaitingApproval: session.awaitingApproval == true || card?.kind == .approval,
            backgroundCount: session.backgroundCount ?? 0, backgroundWaiting: session.backgroundWaiting == true,
            hostStatus: info?.status, hostBackgroundCount: info?.backgroundCount, optimistic: optimistic?.isStarted == true,
            hostOwnsState: true, hasStopRoute: true, activity: activity, model: nil,
            ducklings: info?.ducklings ?? session.ducklings, now: clock.now())
    }

    /// The transcript without the steers still waiting to be taken in.
    var shownMessages: [ChatMessage] { pending.visible(messages) }

    /// The working row's words; nil when no working row draws, "" when it draws with no words (a chat waiting on you).
    var workingLine: String? { dock.showsRow ? (dock.line ?? "") : nil }

    /// Stop is offered on the working row.
    var stopShown: Bool { dock.showsRow && dock.canStop }

    /// The composer's round button with nothing typed.
    var roundButton: RoundButtonKind {
        ComposerPrompt.button(phase: dock.working ? .working : .idle, hasContent: !draft.isEmpty, canStop: dock.canStop)
    }

    /// The queue stack's cards as the person reads them: the text and the label on the card.
    var cards: [String] {
        pending.cards.map { c in
            switch c.kind {
            case .steering: "\(c.label ?? "Steering…"): \(c.text)"
            case .sending: "Sending: \(c.text)"
            case .queued: "Queued: \(c.text)"
            }
        }
    }

    /// What the queue stack above the composer holds (a steer is inline in the stream, not here).
    var stackCards: [String] { pending.stackCards.map { ($0.kind == .sending ? "Sending: " : "Queued: ") + $0.text } }

    /// The steers the host holds that wait to be taken in: the words, and the caption when there is one.
    var inlineSteers: [(text: String, caption: String?)] {
        pending.inlineSteers.map { ($0.text, $0.waitingForHelper ? "Waiting for helper…" : nil) }
    }

    /// The steer steps drawn dimmed in their turn (the host's step says it is not read yet), by the words they carry.
    var waitingSteers: [String] {
        let feed = ChatFeed(timeline, pending: pending)
        return timeline.turns.flatMap { $0.steps.filter { feed.waitingSteers.contains($0.id) } }.map { $0.detail["text"]?.string ?? $0.label }
    }

    /// The finished turns' folds, by the message each sits above: "Worked · 3 steps" over that turn's first reply. A running
    /// turn lists its work in the order it happened and folds nothing.
    var folds: [String: String] {
        var out: [String: String] = [:]
        for t in timeline.turns where t.isEnded {
            let segments = TimelineSteps.segments(of: t)
            for (i, seg) in segments.enumerated() {
                guard case .work(_, let steps, _) = seg else { continue }
                let block = TurnFolding.finished(steps: steps)
                guard !block.folded.isEmpty,
                      let next = segments[(i + 1)...].first(where: { if case .message = $0 { true } else { false } }) else { continue }
                out[next.id] = TurnFolding.foldedTitle(steps: steps, items: block.folded.count) ?? "Worked"
            }
        }
        return out
    }

    /// What the person reads, in order: each turn's prompt, the agent's messages and the steers the agent has taken in
    /// (a steer still waiting is drawn dimmed, not read yet: `waitingSteers`).
    var transcript: [String] {
        let waiting = ChatFeed(timeline, pending: pending).waitingSteers
        var out: [String] = []
        for t in timeline.turns {
            if let p = t.promptMessage() { out.append(p.text) }
            for seg in TimelineSteps.segments(of: t) {
                switch seg {
                case .message(let id): if let step = t.steps.first(where: { $0.id == id }) { out.append(step.label) }
                case .steer(let id, let text, _): if !waiting.contains(id) { out.append(text) }
                case .work: break
                }
            }
        }
        return out
    }

    /// The steers the agent has taken in, by their words.
    var takenSteers: [String] {
        let waiting = ChatFeed(timeline, pending: pending).waitingSteers
        return timeline.turns.flatMap { $0.steps.filter { $0.kind == .steer && !waiting.contains($0.id) } }.map { $0.detail["text"]?.string ?? $0.label }
    }

    /// Every tool call of the running turn in the order it happened, whichever run of work it sits in.
    var workLabels: [String] {
        guard let t = timeline.turns.last(where: { $0.state == .running }) else { return [] }
        return t.steps.filter { $0.kind == .tool }.map(\.label)
    }

    /// The live turn's work, as the view draws it: the listed block (older steps fold into a line, the newest are shown).
    var liveBlock: TurnBlock? {
        for t in timeline.turns where t.state == .running {
            for case .work(_, let steps, true) in TimelineSteps.segments(of: t) { return TurnFolding.block(steps: steps, working: true) }
        }
        return nil
    }

    /// The live turn's listed steps (the working turn's, newest last), as plain labels.
    var liveSteps: [String] {
        guard dock.isWorking, let block = liveBlock else { return [] }
        return (block.folded + block.shown).map(Self.label)
    }

    /// Every background helper of the live or the given finished turn, with whether it still runs.
    func helpers(inTurnOf messageText: String? = nil) -> [(label: String, running: Bool)] {
        let steps: [ActivityStep]
        if let messageText, let m = messages.first(where: { $0.role == .user && $0.text == messageText }), let t = m.turnId {
            steps = turnWork[t] ?? []
        } else { steps = activity }
        let block = TurnFolding.block(steps: steps, working: false)
        return block.folded.compactMap { item in
            if case .tool(_, let p, let running, let detail) = item, case .subagent(_, _, let state)? = detail {
                return (p.target, running || state == .running)
            }
            return nil
        }
    }

    static func label(_ item: TurnItem) -> String {
        switch item {
        case .thinking(_, let text, _, _): "Thinking: \(text)"
        case .tool(_, let p, _, _): "\(p.verb) \(p.target)"
        }
    }

    /// What a user message is drawn as: its words, and the pictures its tokens name.
    func bubble(_ m: ChatMessage) -> (words: String, pictures: [String]) {
        let s = ImageAttachments.split(m.text)
        return (s.words, s.paths)
    }
}

struct DownTransport: HTTPTransport {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { throw TransportError.connectionRefused }
}
