import Foundation
import Observation

/// What `RoomSession` needs from the host: the Room's reads and its stream. `RoomClient` is the production adapter;
/// `FakeRoomClient` (tests) is the other, so the session's loading, retrying and catching up run without a host or a clock.
public protocol RoomPort: Sendable {
    /// nil from a host without the route.
    func page(project: String, since: Int?, before: Int?, limit: Int?) async throws -> RoomPage?
    func stream(project: String) -> AsyncStream<RoomStreamEvent>
    /// nil from a host without the route.
    func away(project: String, since: Int64?) async throws -> AwayDigest?
    /// nil from a host without the routes, a flag off, or a Member's view.
    func readState(project: String) async throws -> RoomReadState?
    /// A Duck's thread for the Room's panel. nil from a host without the route or a Member's view.
    func duckThread(projectId: String, sessionId: String) async throws -> DuckThread?
    /// Writes straight to that Duck's chat; the daemon formats a quote of `quotePostId`.
    @discardableResult
    func sendToDuckThread(projectId: String, sessionId: String, text: String, quotePostId: String?, clientNonce: String?) async throws -> DuckThreadSendResult
}

extension RoomClient: RoomPort {
    public func stream(project: String) -> AsyncStream<RoomStreamEvent> { events(project: project) }
}

/// One Pond's Room as the Mac holds it: the feed, where its loading stands, and the Member's view of the Owner. It reads the
/// first page, follows the stream, catches up after a drop or a gap, retries a failed load, and pages back; the app's
/// `PondRoomModel` keeps view state (drafts, threads, sends) and delegates every read to it.
///
/// Every read of a page goes through `read(_:)`: read -> apply to the feed -> Member fields -> phase. One in-flight
/// operation (`inFlight`) keeps the stream follower and the rail's warmer from reading at once.
@MainActor @Observable
public final class RoomSession {
    public enum Phase: Equatable, Sendable { case loading, ready, unavailable, failed, engineUpdating }

    public static let pageSize = 50
    /// How long a failed first read waits before it tries again.
    public static let retryDelay: Duration = .seconds(3)

    public let projectId: String
    /// A Member's view of someone else's pond: the host answers from what the Owner's Mac published.
    public let member: Bool

    public var feed = RoomFeed() { didSet { feedRevision &+= 1 } }
    /// Bumped on every change to `feed`: the stamp the folded rows are kept by.
    public private(set) var feedRevision = 0
    /// Member's view: the sentence shown while the Owner's Mac is not running; nil while it is.
    public var ownerOffline: String?
    /// Member's view: false when the Owner turned messaging off for this person.
    public private(set) var canPost = true
    public private(set) var phase: Phase = .loading
    public private(set) var loadingOlder = false
    /// The last earlier-page read failed; cleared when it is tried again.
    public private(set) var olderFailed = false
    /// What happened since the person last read (Room v3); nil until read, or from a host without the route.
    public private(set) var away: AwayDigest?

    /// A post that came through the stream, after the feed took it.
    @ObservationIgnored public var onPost: ((RoomPost) -> Void)?
    /// Where the page's and the stream's WorkState views and Attention views go (the app's shared stores; nil in a test that does
    /// not read them). A Member's Room is the Owner's published copy: it carries neither.
    @ObservationIgnored public var work: WorkStore?
    @ObservationIgnored public var attention: AttentionStore?

    private enum Operation { case following, warming }
    private enum Mode { case first(readState: Bool, yieldIfLoaded: Bool), since }
    private enum Outcome { case applied, absent, superseded }

    @ObservationIgnored private var inFlight: Operation?
    /// Followers waiting for the warm read in flight to end.
    @ObservationIgnored private var warmWaiters: [CheckedContinuation<Void, Never>] = []
    @ObservationIgnored private var port: (any RoomPort)?
    @ObservationIgnored private let clock: any BrokerClock
    @ObservationIgnored private let engineUpdating: @Sendable (Error) async -> Bool

    public init(
        projectId: String, member: Bool = false, port: (any RoomPort)? = nil, clock: any BrokerClock = SystemBrokerClock(),
        engineUpdating: @escaping @Sendable (Error) async -> Bool = { await EngineUpdateState.calmLine(after: $0) != nil }
    ) {
        self.projectId = projectId
        self.member = member
        self.port = port
        self.clock = clock
        self.engineUpdating = engineUpdating
    }

    /// The host to read from; the app hands it over with each call, so the session takes the latest.
    public func use(_ port: any RoomPort) { self.port = port }

    // MARK: Operations

    /// Reads the room, then follows its stream until the task is cancelled. A second call while one follows does nothing.
    /// A warm read in flight is joined, not repeated: when it landed, the follower goes straight to the stream; when it
    /// failed, the follower does its own first read with retries.
    public func run() async {
        if inFlight == .warming { await withCheckedContinuation { warmWaiters.append($0) } }
        guard inFlight != .following else { return }
        inFlight = .following
        defer { if inFlight == .following { inFlight = nil } }
        if !feed.loaded { await load() }
        await loadAway()
        guard phase == .ready || phase == .failed || phase == .engineUpdating, let port else { return }
        for await event in port.stream(project: projectId) {
            switch event {
            case .hello(let latest): await react(feed.hello(latestSeq: latest))
            case .post(let p):
                var f = feed
                let effect = f.receive(p)
                feed = f
                onPost?(p)
                await react(effect)
            case .task(let j):
                feed.upsert(job: j)
                if let v = j.work { work?.apply(task: v) }
            case .work(let frame): work?.apply(frame)
            case .attention(let frame): attention?.apply(frame)
            case .thread(let t): feed.upsert(thread: t)
            case .decision(let d): feed.upsert(decision: d)
            case .owner(let line): ownerOffline = RoomOwnerLine.streamed(line)
            case .reconnected: await catchUp()
            }
        }
    }

    /// Reads (or catches up) the room without following its stream, for the rail's Tasks list on a page that is not the Room.
    /// Does nothing while the Room itself is following (that keeps the same feed current) or another warm is reading.
    public func warm() async {
        guard inFlight == nil else { return }
        inFlight = .warming
        defer {
            if inFlight == .warming { inFlight = nil }
            let waiting = warmWaiters
            warmWaiters = []
            for w in waiting { w.resume() }
        }
        if feed.loaded { await catchUp(); return }
        // Quiet on a failure or a missing route; gives way when the Room was read meanwhile.
        _ = try? await read(.first(readState: false, yieldIfLoaded: true))
    }

    /// Try again on a Room that failed to load: shows the skeleton and reads once now instead of waiting for the next
    /// automatic attempt. A failure goes back to the failed state, which keeps retrying on its own. The `.loading` phase
    /// it sets is what refuses a second Try again while this one reads.
    public func retryLoad() async {
        guard phase == .failed || phase == .engineUpdating, !feed.loaded else { return }
        let previous = phase
        phase = .loading
        do {
            switch try await read(.first(readState: false, yieldIfLoaded: true)) {
            case .applied: break
            case .absent: phase = .unavailable
            case .superseded: phase = .ready
            }
        } catch { phase = previous }
    }

    /// The page before the oldest row held, put in front.
    public func loadOlder() async {
        guard feed.hasMoreBefore, !loadingOlder, let before = feed.oldestSeq, let port else { return }
        loadingOlder = true
        olderFailed = false
        defer { loadingOlder = false }
        guard let page = try? await port.page(project: projectId, since: nil, before: before, limit: Self.pageSize) else { olderFailed = true; return }
        var f = feed
        f.prepend(page: page, pageSize: Self.pageSize)
        feed = f
    }

    /// What happened since the person last read; nothing changes where the host does not serve it.
    public func loadAway() async {
        guard let port, let digest = try? await port.away(project: projectId, since: nil) else { return }
        away = digest
    }

    /// Reads the Pond's place from the host and hands it to the `AttentionStore`; nothing where the host does not serve it (a Member,
    /// flag off).
    public func loadReadState() async {
        guard !member, let port, let state = try? await port.readState(project: projectId) else { return }
        attention?.apply(unread: [state])
    }

    // MARK: The one read path

    /// The first read, retried every `retryDelay` until it lands or the task is cancelled.
    private func load() async {
        while true {
            do {
                switch try await read(.first(readState: true, yieldIfLoaded: false)) {
                case .applied: return
                case .absent, .superseded: phase = .unavailable; return
                }
            } catch {
                phase = await engineUpdating(error) ? .engineUpdating : .failed
                try? await clock.sleep(for: Self.retryDelay)
                // A Try again may have read the Room while this waited.
                if feed.loaded { phase = .ready; return }
                if Task.isCancelled { return }
            }
        }
    }

    private func catchUp() async {
        guard feed.loaded else { await load(); return }
        _ = try? await read(.since)
    }

    private func react(_ effect: RoomFeedEffect) async {
        if case .refetch = effect { await catchUp() }
    }

    /// Read a page -> apply it to the feed -> the Member's fields -> the phase. Throws what the host threw.
    private func read(_ mode: Mode) async throws -> Outcome {
        guard let port else { return .absent }
        switch mode {
        case .first(let withReadState, let yieldIfLoaded):
            guard let page = try await port.page(project: projectId, since: nil, before: nil, limit: Self.pageSize) else { return .absent }
            if yieldIfLoaded && feed.loaded { return .superseded }
            apply(page, pageSize: Self.pageSize)
            PerfSignpost.lap(.roomFirstPaint, "firstPageApplied")
            if withReadState { await loadReadState() }
            phase = .ready
        case .since:
            guard let page = try await port.page(project: projectId, since: feed.latestSeq, before: nil, limit: nil) else { return .absent }
            apply(page, pageSize: nil)
        }
        return .applied
    }

    private func apply(_ page: RoomPage, pageSize: Int?) {
        var f = feed
        f.apply(page: page, pageSize: pageSize)
        feed = f
        if member { ownerOffline = page.ownerOffline; canPost = page.canPost; return }
        work?.load(tasks: page.tasks ?? [])
        if let a = page.attention { attention?.apply(page: a, pond: projectId) }
    }
}
