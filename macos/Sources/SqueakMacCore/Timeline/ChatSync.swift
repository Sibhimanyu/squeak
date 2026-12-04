import Foundation

/// Where an open chat's `ChatSync` reads from: the host's timeline log and the stored rows that tool details come from.
/// One value is bound to one chat. The production one is `NativeChatSyncSource`; tests use it over a scripted host.
public protocol ChatSyncSource: Sendable {
    /// A page of the chat's log (`since` a seq, or the newest `turns`, or the `turns` before `before`). Throws for a host
    /// that has no timeline route (`AdapterError.http(404)`), or for one that is down.
    func timeline(since: Int?, turns: Int?, before: Int?) async throws -> TimelinePage
    /// What opens under tool rows (output, diffs) for the turns from the message `fromPromptSeq` on; nil when it cannot be read.
    func details(fromPromptSeq: Int) async -> [String: ToolDetail]?
}

/// The production source: the chat's `NativeAdapter` for the log, the host's stored rows (mapped off the main thread) for details.
public struct NativeChatSyncSource: ChatSyncSource {
    let adapter: NativeAdapter
    let host: NativeHostClient
    let session: HostSession

    public init(adapter: NativeAdapter, host: NativeHostClient, session: HostSession) {
        self.adapter = adapter; self.host = host; self.session = session
    }

    public func timeline(since: Int?, turns: Int?, before: Int?) async throws -> TimelinePage {
        try await adapter.timeline(for: session, since: since, turns: turns, before: before)
    }

    public func details(fromPromptSeq from: Int) async -> [String: ToolDetail]? {
        guard let hid = NativeSessionId(key: session.key),
              let rows = try? await host.messages(id: hid, after: max(0, from - 1), limit: 3000, skipping: NativeTranscript.unreadKinds)
        else { return nil }
        // Mapping thousands of rows is not main-thread work: it ran there, in the middle of opening a chat and of every step.
        return await Task.detached(priority: .userInitiated) { NativeTranscript.map(rows).details }.value
    }
}

/// What this Mac last held of each chat's log, so reopening a chat paints at once and the stream only catches up.
@MainActor
public final class ChatTimelineCache {
    public static let limit = 12
    private var held: [SessionKey: TurnTimeline] = [:]

    public init() {}

    public subscript(key: SessionKey) -> TurnTimeline? { held[key] }

    public var count: Int { held.count }

    /// Keeps `timeline` for `key` once it has a baseline; another chat goes when more than `limit` are held.
    public func remember(_ timeline: TurnTimeline, for key: SessionKey) {
        guard timeline.hasBaseline else { return }
        held[key] = timeline
        if held.count > Self.limit, let drop = held.keys.first(where: { $0 != key }) { held[drop] = nil }
    }
}

/// Keeps one open chat's `TurnTimeline` in step with the host: the first read (retried, never blank), resume after a
/// reconnect or a poll, a log the host has reset, a gap it cannot fill, an empty newest page paged back by itself,
/// older turns on request, tool details as decoration, and the person's own presses. The app forwards stream events in
/// and publishes what `onChange` says; nothing here knows a window.
@MainActor
public final class ChatSync {
    /// What moved. `.timeline`: the rows may have changed (publish). `.event`: the same, from a stream event (also push the
    /// streaming text, forced). `.delta`: only the streaming text moved (push it, unforced). `.hostLacksTimeline`: the host
    /// answered 404/400 for the route, so the chat must use the legacy path.
    public enum Change: Equatable, Sendable { case timeline, event, delta, hostLacksTimeline }

    /// A first read that failed is read again this many times, spaced `attempt * retrySpacing` seconds.
    public static let maxRetries = 5
    public static let retrySpacing = 1.5
    /// How many older pages an empty newest page may pull in by itself.
    public static let emptyViewBudget = 4
    public static let detailsDelay = Duration.milliseconds(800)
    public static let earlierError = "Couldn't load earlier messages"

    public let key: SessionKey
    public private(set) var timeline: TurnTimeline
    /// The first page of the log has been read.
    public private(set) var ready = false
    /// What opens under tool rows, by step id (decoration only; read from the stored rows).
    public private(set) var details: [String: ToolDetail] = [:]
    public private(set) var olderLoading = false
    public private(set) var olderError: String?
    /// The host has no timeline route (an older one).
    public private(set) var hostLacksTimeline = false
    public var onChange: (@MainActor (Change) -> Void)?

    private let source: any ChatSyncSource
    private let clock: any BrokerClock
    private let cache: ChatTimelineCache?
    private var closed = false
    private var retrying = false
    private var detailsPending = false
    private var background: [UUID: Task<Void, Never>] = [:]

    /// `cached` (else what `cache` holds for the chat) is painted at once; the host's page then catches it up.
    public init(
        key: SessionKey, source: any ChatSyncSource, clock: any BrokerClock = SystemBrokerClock(),
        cache: ChatTimelineCache? = nil, cached: TurnTimeline? = nil
    ) {
        self.key = key; self.source = source; self.clock = clock; self.cache = cache
        timeline = cached ?? cache?[key] ?? TurnTimeline()
    }

    // MARK: Read side

    public var streamingText: String { timeline.current?.streaming?.text ?? "" }

    public func presentation(now: Date) -> TimelinePresentation {
        TimelinePresentation(timeline, details: details, now: now, olderLoading: olderLoading, olderError: olderError, ready: ready)
    }

    /// Ends this sync (the chat is no longer the open one): nothing it has in flight changes anything afterwards.
    public func close() {
        closed = true
        for t in background.values { t.cancel() }
    }

    /// Waits until nothing is in flight (retries, details, paging, including what those start). For callers that must see
    /// the end state; the app never waits on it.
    public func settled() async {
        while let t = background.values.first { await t.value }
    }

    // MARK: Opening and resuming

    /// The first read of the chat's log; false when the host has no timeline (an older one), which sends the chat down the
    /// old path. A read that failed returns true and is read again by itself.
    public func open() async -> Bool {
        switch await start() {
        case .ready: return true
        case .lacksTimeline: return false
        case .failed: scheduleRetry(); return true
        }
    }

    /// Reads what the timeline is missing after `lastSeq` (a reconnect, a poll, a gap). Duplicates change nothing.
    public func resync() async {
        guard !closed else { return }
        guard ready || timeline.hasBaseline else { _ = await open(); return }
        guard let page = try? await source.timeline(since: timeline.lastSeq, turns: nil, before: nil), !closed else { return }
        // The host's log is behind this Mac's (its database was reset): what is held is from a log that no longer exists.
        if page.lastSeq < timeline.lastSeq {
            timeline = TurnTimeline()
            ready = false
            _ = await open()
            return
        }
        timeline.load(page.events)
        await closeGap()
        emit(.timeline)
    }

    /// One stream event into the timeline.
    public func apply(_ e: TimelineEvent) async {
        guard !closed else { return }
        let applied = timeline.apply(e)
        if case .held = applied { await closeGap() }
        if case .turnEnded = e.body { scheduleDetails() }
        if case .step(let step) = e.body, step.status != .running { scheduleDetails() }
        emit(.event)
    }

    public func apply(_ d: ReplyDelta) {
        guard !closed else { return }
        timeline.apply(d)
        emit(.delta)
    }

    // MARK: The person's presses

    /// A press of Send: its row exists before anything is sent (a steer or a queued message sit behind the running turn).
    public func sendPressed(nonce: UUID, text: String, midTurn: Bool = false, steer: Bool = false) {
        guard !closed else { return }
        if midTurn, steer {
            timeline.steer(nonce: nonce.uuidString, text: text, at: clock.now())
        } else {
            timeline.send(nonce: nonce.uuidString, text: text, at: clock.now(), behindTurn: midTurn)
        }
        emit(.timeline)
    }

    public func sendFailed(nonce: UUID, reason: String) {
        guard !closed else { return }
        timeline.markNotSent(nonce: nonce.uuidString, reason: reason)
        emit(.timeline)
    }

    public func discard(id: String) {
        guard !closed, let m = timeline.chatMessages.first(where: { $0.id == id }), let c = m.clientId else { return }
        timeline.discard(nonce: c.uuidString)
        emit(.timeline)
    }

    // MARK: Older turns

    /// The next older page of turns, placed above without moving what is shown. One at a time; a failure sets `olderError`.
    public func loadEarlier() { loadEarlier(then: nil) }

    private func loadEarlier(then: (@MainActor () -> Void)?) {
        guard !closed, !olderLoading else { return }
        // No turn held yet (the first page showed none): "before" the newest event reads the newest turns again.
        let before = timeline.oldestSeq ?? (timeline.lastSeq + 1)
        olderLoading = true
        olderError = nil
        emit(.timeline)
        track { [weak self] in
            guard let self else { return }
            defer { olderLoading = false; if !closed { emit(.timeline) } }
            do {
                let page = try await source.timeline(since: nil, turns: TimelinePaging.olderPage, before: before)
                guard !closed else { return }
                timeline.prepend(page.events, hasEarlier: page.hasEarlier)
                scheduleDetails()
                olderLoading = false
                emit(.timeline)
                then?()
            } catch {
                olderError = Self.earlierError
            }
        }
    }

    // MARK: Internals

    private enum Start { case ready, lacksTimeline, failed }

    private func start() async -> Start {
        do {
            let page = try await source.timeline(since: nil, turns: TimelinePaging.firstPage, before: nil)
            guard !closed else { return .ready }
            // The host's log is behind what this Mac held (reset or rebuilt): that is from a log that no longer exists.
            if page.lastSeq < timeline.lastSeq { timeline = TurnTimeline() }
            timeline.load(page.events, hasEarlier: page.hasEarlier)
            ready = true
            emit(.timeline)
            await closeGap()
            fillEmptyView()
            scheduleDetails()
            return .ready
        } catch let e as AdapterError {
            if case .http(let code) = e, code == 404 || code == 400 {
                hostLacksTimeline = true
                emit(.hostLacksTimeline)
                return .lacksTimeline
            }
            // Anything else (the host is down for a moment, a slow read): try again shortly, never leave the chat blank.
            return .failed
        } catch { return .failed }
    }

    /// A first read that failed is read again (a few times, spaced) until the chat has its baseline. One chain at a time.
    private func scheduleRetry() {
        guard !closed, !retrying else { return }
        retrying = true
        let clock = self.clock
        track { [weak self] in
            for attempt in 1...Self.maxRetries {
                try? await clock.sleep(for: .seconds(Double(attempt) * Self.retrySpacing))
                guard let self, !closed, !ready else { break }
                if await start() != .failed { break }
            }
            self?.retrying = false
        }
    }

    /// A newest page with nothing to draw (all its turns hidden kinds, or no turn at all) while older turns exist pages
    /// older ones in by itself, a few times, so the chat never sits on a bare "Load earlier messages".
    private func fillEmptyView(budget: Int = ChatSync.emptyViewBudget) {
        guard budget > 0, !closed, timeline.hasEarlier, !olderLoading,
              TimelinePresentation(timeline, now: clock.now()).messages.isEmpty else { return }
        loadEarlier { [weak self] in self?.fillEmptyView(budget: budget - 1) }
    }

    /// A gap the host cannot fill (it trimmed its log) is stepped over, so the chat never waits on it for good.
    private func closeGap() async {
        guard timeline.gapSince != nil else { return }
        if let page = try? await source.timeline(since: timeline.lastSeq, turns: nil, before: nil), !closed {
            timeline.load(page.events)
        }
        if timeline.gapSince != nil { timeline.acceptGap() }
    }

    /// What opens under a tool row (its output, an edit's diff) is not in the timeline: it is read from the stored rows for the
    /// newest turns and filed by step id. It decorates steps that exist; it never adds or removes one.
    private func scheduleDetails() {
        guard !detailsPending, !closed else { return }
        detailsPending = true
        let clock = self.clock
        track { [weak self] in
            try? await clock.sleep(for: Self.detailsDelay)
            guard let self else { return }
            defer { detailsPending = false }
            guard !closed else { return }
            let from = timeline.turns.suffix(6).compactMap { $0.promptMessageId.flatMap { Int($0.dropFirst("native-".count)) } }.first
            guard let from, let mapped = await source.details(fromPromptSeq: from), !closed else { return }
            if mapped != details.filter({ mapped[$0.key] != nil }) || mapped.count != details.count {
                details.merge(mapped) { _, new in new }
                emit(.timeline)
            }
        }
    }

    private func track(_ body: @escaping @MainActor () async -> Void) {
        let id = UUID()
        background[id] = Task { [weak self] in
            await body()
            self?.background[id] = nil
        }
    }

    private func emit(_ change: Change) {
        if change == .timeline || change == .event { cache?.remember(timeline, for: key) }
        onChange?(change)
    }
}
