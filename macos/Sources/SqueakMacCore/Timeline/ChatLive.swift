import Foundation

/// What the open chat's `ChatLive` reads from the session host: the event stream, the host's record of the chat, its
/// newest message seq, the open requests, the queue stack, and a warm-up. One value is bound to one chat. The production
/// one is `NativeChatLiveSource`; tests use a scripted stream and the fake host.
public protocol ChatLiveSource: Sendable {
    /// Live events from the newest message seq the caller holds, with the timeline events after `timelineAfter` replayed
    /// first. Reconnects itself on a dropped connection; ends when the caller stops reading.
    func events(after: Int, timelineAfter: Int) -> AsyncStream<NativeEvent>
    /// The host's record of the chat (status, model, mode, helpers).
    func session() async throws -> NativeSession
    /// The newest message seq the host holds for the chat; 0 for none or when it cannot be read.
    func newestSeq() async -> Int
    func openRequests() async throws -> [NativeRequest]
    func pending() async throws -> [NativePendingItem]
    /// Has the host get the chat's agent ready. Never fails visibly.
    func warm() async
}

/// The production source: the chat's `NativeAdapter` and its host client.
public struct NativeChatLiveSource: ChatLiveSource {
    let adapter: NativeAdapter
    let host: NativeHostClient
    let chat: HostSession

    public init(adapter: NativeAdapter, host: NativeHostClient, session: HostSession) {
        self.adapter = adapter; self.host = host; chat = session
    }

    public func events(after: Int, timelineAfter: Int) -> AsyncStream<NativeEvent> {
        adapter.events(for: chat, after: after, timelineAfter: timelineAfter)
    }

    public func session() async throws -> NativeSession { try await adapter.info(for: chat) }

    public func newestSeq() async -> Int {
        guard let id = NativeSessionId(key: chat.key) else { return 0 }
        return (try? await host.messages(id: id, before: nil, limit: 1))?.last?.seq ?? 0
    }

    public func openRequests() async throws -> [NativeRequest] { try await adapter.openRequests(for: chat) }
    public func pending() async throws -> [NativePendingItem] { try await adapter.pending(for: chat) }
    public func warm() async { await adapter.warm(chat) }
}

/// Follows one open Squeak chat for as long as it is on screen: reads what the host knows, then the event stream,
/// reconnecting by itself (on end, on silence after a send, on a poll that finds the Mac behind), and turns it into
/// what the screens hold: the host's record of the chat, the card that waits on the person, the queue stack, and,
/// through its `ChatSync`, the timeline. The app publishes what `onChange` says and nothing else; no view knows a stream.
///
/// `run()` returns when the task running it is cancelled or the chat is `close`d. Nothing it has in flight changes
/// anything after that.
@MainActor
public final class ChatLive {
    /// The one thing the app learns about. Read the matching property on `ChatLive` for the new value.
    public enum Change: Equatable, Sendable {
        /// `info` moved (the host's record, or its status word alone).
        case info
        /// `card` moved: a request arrived, was answered, or the host's list replaced it.
        case card
        /// `pending` moved.
        case pending
        /// The sync's own change (publish the timeline, push the streaming text).
        case timeline(ChatSync.Change)
        /// A status that moved the catalog's row was seen: ask the broker for a refresh (it spaces nudges itself).
        case nudgeBroker
        /// A host event about a chat the person sent to, for the Mac's "working from the press" overlay.
        case observe(Observation)
        /// The stream was reopened after a drop: whatever else the app reads about the chat (its rules) may be stale.
        case reconnected
    }

    public enum Observation: Equatable, Sendable {
        case message(seq: Int, role: MessageRole)
        case status(SessionState)
    }

    /// How often the ticker looks at the clock.
    public static let tickEvery = Duration.seconds(1)

    public let key: SessionKey
    public let sync: ChatSync
    /// The host's record of the chat; nil until the first read (or while the host cannot be read).
    public private(set) var info: NativeSession?
    public private(set) var card: NativeCard?
    /// The queue stack above the composer: the host's queued messages and steers in flight, and this Mac's own sends it
    /// has not seen listed yet. Change it only through `updatePending`.
    public private(set) var pending = NativePendingStack()
    /// The host announces `pending` events itself: then a bare `queue` frame needs no read.
    public private(set) var hostSendsPending = false
    /// Newest message seq the stream delivered (or the host held when the chat opened).
    public private(set) var lastSeq = 0
    public var onChange: (@MainActor (Change) -> Void)?

    private let source: any ChatLiveSource
    private let clock: any BrokerClock
    private let agent: String
    private let log: @Sendable (String) -> Void
    private var watchdog = NativeSyncWatchdog()
    private var live = NativeLiveState()
    private var lastStatus: String?
    private var closed = false
    private var cutStream: (() -> Void)?
    /// When Send was pressed for the turn being timed (logged: first event, first agent row).
    private var sendStart: ContinuousClock.Instant?
    private var firstEventLogged = false
    private var handled = 0

    /// `agent`: the name a request card speaks of ("Claude", "Codex"). `log` takes the timing lines.
    public init(
        key: SessionKey, agent: String, source: any ChatLiveSource, sync: ChatSync, clock: any BrokerClock = SystemBrokerClock(),
        log: @escaping @Sendable (String) -> Void = { _ in }
    ) {
        self.key = key; self.agent = agent; self.source = source; self.sync = sync; self.clock = clock; self.log = log
        sync.onChange = { [weak self] change in self?.emit(.timeline(change)) }
    }

    /// This follow has ended (`close`, or its `run` returned): it takes nothing more in.
    public var isClosed: Bool { closed }

    /// How many stream events have been handled in full (for a caller that must see the end state).
    public var eventsHandled: Int { handled }

    /// Ends this chat's following: the loop stops and nothing in flight changes anything afterwards.
    public func close() {
        guard !closed else { return }
        closed = true
        cutStream?()
        sync.close()
    }

    // MARK: What the app tells it

    /// A press of Send (or an answer) on this chat: the watchdog expects the host to say something within moments, and the
    /// timings start now, not once the POST has come back.
    public func sendPressed(at pressed: ContinuousClock.Instant = .now) {
        guard !closed else { return }
        watchdog.noteSend(at: clock.now())
        sendStart = pressed
        firstEventLogged = false
    }

    /// A restarted follow starts from what the chat's screens already show, silently (nothing is published): the host's
    /// reads that follow reconcile it.
    func resume(info: NativeSession?, card: NativeCard?, pending: NativePendingStack) {
        guard !closed else { return }
        self.info = info; self.card = card; self.pending = pending
    }

    /// The host's record was read elsewhere (after a mode or model change): this is what the next status patch starts from.
    public func adopt(info read: NativeSession) {
        guard !closed, info != read else { return }
        info = read
        emit(.info)
    }

    /// Requests the host lists: the card is the first one, changed only when it is another request.
    public func show(requests: [NativeRequest]) {
        guard !closed else { return }
        let next = NativeCards.card(for: requests, agent: agent)
        guard next?.id != card?.id else { return }
        card = next
        emit(.card)
    }

    /// The card was answered here: it goes now, so a double press cannot answer twice.
    public func clearCard() {
        guard !closed, card != nil else { return }
        card = nil
        emit(.card)
    }

    /// The only way the queue stack changes from outside (a local card, its settling, a hidden control, the host's list).
    public func updatePending(_ body: (inout NativePendingStack) -> Void) {
        guard !closed else { return }
        var next = pending
        body(&next)
        guard next != pending else { return }
        pending = next
        emit(.pending)
    }

    /// Reads the host's queue stack and shows it (a bare `queue` frame, or after an action on it).
    public func refreshPending() async {
        guard let list = try? await source.pending(), !closed else { return }
        let now = clock.now()
        updatePending { $0.apply(.snapshot(list), now: now); $0.prune(now: now) }
    }

    // MARK: Running

    /// Reads what the host knows, then follows the stream until cancelled or closed.
    public func run() async {
        defer { close() }
        await readHost()
        guard !closed, !Task.isCancelled else { return }
        await sync.open()
        guard !closed, !Task.isCancelled else { return }
        let newest = await source.newestSeq()
        watchdog = NativeSyncWatchdog()
        lastSeq = newest
        live = NativeLiveState()
        lastStatus = nil
        let ticker = Task { [weak self] in await self?.tick() }
        defer { ticker.cancel() }
        var resumeAfter = newest
        var reconnects = 0
        while !Task.isCancelled && !closed {
            watchdog.noteReconnect(at: clock.now())
            if reconnects > 0 {
                log("native stream reconnect #\(reconnects) after seq \(resumeAfter)")
                // A restarted host has no warm runner: ask for one again, so the next send is not a cold start.
                Task { [source] in await source.warm() }
            }
            reconnects += 1
            if resumeAfter != newest {
                await readHost()
                emit(.reconnected)
            }
            let stream = source.events(after: resumeAfter, timelineAfter: sync.timeline.lastSeq)
            let events = AsyncStream<NativeEvent> { c in
                let pump = Task { for await e in stream { c.yield(e) }; c.finish() }
                self.cutStream = { pump.cancel(); c.finish() }
                c.onTermination = { _ in pump.cancel() }
            }
            for await event in events {
                if Task.isCancelled || closed { break }
                await handle(event)
                handled += 1
            }
            if Task.isCancelled || closed { break }
            // The stream ended (a forced reconnect, or the host dropped it): reopen from what the Mac has.
            resumeAfter = max(lastSeq, newest)
        }
    }

    /// The host's record of the chat, its open requests and its queue stack, read together.
    private func readHost() async {
        if let read = try? await source.session(), !closed { setInfo(read) }
        if let requests = try? await source.openRequests(), !closed { show(requests: requests) }
        await refreshPending()
    }

    private func setInfo(_ read: NativeSession) {
        guard info != read else { return }
        info = read
        emit(.info)
    }

    /// Once a second: a queued send the host never listed does not stay a card, and the watchdog speaks.
    private func tick() async {
        while !Task.isCancelled && !closed {
            try? await clock.sleep(for: Self.tickEvery)
            guard !Task.isCancelled, !closed else { return }
            let now = clock.now()
            if pending.hasStale(now: now) { updatePending { $0.prune(now: now) } }
            switch watchdog.tick(at: now) {
            case .none: break
            case .reconnect: cutStream?()
            case .poll:
                guard let read = try? await source.session(), !closed else { continue }
                // The host's own word reaches the dock and the Stop button whatever the catalog says.
                setInfo(read)
                // The safety net is the timeline's own resume: whatever it is missing after its last seq, idempotently.
                await sync.resync()
            }
        }
    }

    // MARK: One event

    private func handle(_ event: NativeEvent) async {
        watchdog.noteEvent(at: clock.now())
        if let t0 = sendStart, !firstEventLogged {
            firstEventLogged = true
            log("send first event \(Self.ms(since: t0)) ms")
        }
        if case .status(let st) = event { watchdog.noteStatus(st) }
        if case .message(let m) = event {
            lastSeq = max(lastSeq, m.seq)
            if m.role != "user", watchdog.awaitingAgentRow {
                watchdog.noteAgentRow()
                if let t0 = sendStart { log("send first agent row \(Self.ms(since: t0)) ms"); sendStart = nil }
            }
            emit(.observe(.message(seq: m.seq, role: m.role == "user" ? .user : .assistant)))
        }
        if case .status(let st) = event {
            // The host's word reaches the working line and Stop at once, not only after the info read below (which can fail).
            if info != nil, info?.status != st { info?.status = st; emit(.info) }
            emit(.observe(.status(Self.sessionState(hostStatus: st))))
        }
        if let change = event.pendingChange {
            hostSendsPending = true
            let now = clock.now()
            updatePending { $0.apply(change, now: now) }
        }
        _ = live.apply(event)
        // The feed is one ordered log: an event into the reducer, and from there onto the screens.
        switch event {
        case .timeline(let e): await sync.apply(e)
        case .replyDelta(let d): sync.apply(d)
        case .connected, .reset: await sync.resync()
        default: break
        }
        guard !closed else { return }
        switch event {
        case .request, .requestResolved, .connected, .reset:
            // After a reset or a reconnect the held requests are cleared and the host re-sends the live ones.
            show(requests: live.requests)
        case .status(let st):
            let moved = st != lastStatus
            lastStatus = st
            // A status that moves the catalog's row (the working row follows it) is read now; a repeat of the same one
            // (only its context count changed) rides the poll, and the broker spaces nudges apart in any case.
            guard moved else { break }
            if let read = try? await source.session(), !closed { setInfo(read) }
            emit(.nudgeBroker)
            guard !closed, let status = live.status else { break }
            if NativeLiveState.needsRequestRefetch(status: status, hasCard: card != nil) {
                // Waiting on the person with no card: the request event was missed. Ask the host for its list.
                if let list = try? await source.openRequests(), !closed {
                    live.replaceRequests(list)
                    show(requests: list)
                }
            } else if !NativeLiveState.needsRequestRefetch(status: status, hasCard: false) {
                clearCard()
            }
        case .queueChanged:
            _ = live.takeQueueDirty()
            if !hostSendsPending { await refreshPending() }
        default: break
        }
    }

    private func emit(_ change: Change) {
        guard !closed else { return }
        onChange?(change)
    }

    // MARK: Words the host and the screens share

    /// The host's status word as the state the chat shows.
    public static func sessionState(hostStatus: String) -> SessionState {
        switch hostStatus {
        case "working", "stopping", "waiting": .working
        case "idle": .idle
        case "error": .error
        case "awaiting_approval", "awaiting_plan", "awaiting_answer": .blocked
        default: .unknown
        }
    }

    public static func ms(since t0: ContinuousClock.Instant) -> Int {
        let d = ContinuousClock.now - t0
        return Int(d.components.seconds * 1000 + d.components.attoseconds / 1_000_000_000_000_000)
    }
}
