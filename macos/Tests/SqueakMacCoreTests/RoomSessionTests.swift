import Foundation
import Testing

@testable import SqueakMacCore

/// The test adapter for `RoomPort`: scripted page answers (in call order), a stream the test yields into, and a gate that
/// holds a page read open so a test can start a second operation while the first is in flight.
final class FakeRoomClient: RoomPort, @unchecked Sendable {
    struct PageCall: Equatable { var since: Int?; var before: Int?; var limit: Int? }

    private let lock = NSLock()
    private var script: [Result<RoomPage?, Error>] = []
    private var calls: [PageCall] = []
    private var gate: CheckedContinuation<Void, Never>?
    private var gateArmed = false
    private var ended = false
    private var early: [RoomStreamEvent] = []
    private var continuation: AsyncStream<RoomStreamEvent>.Continuation?
    var digest: AwayDigest?

    /// The answers the next page reads give, one per read; the last repeats.
    func answer(_ results: Result<RoomPage?, Error>...) { lock.withLock { script = results } }
    func answerPages(_ pages: RoomPage...) { lock.withLock { script = pages.map { .success($0) } } }
    var pageCalls: [PageCall] { lock.withLock { calls } }
    /// Holds the next page read until `release()`.
    func holdNextPage() { lock.withLock { gateArmed = true } }
    func release() { let g = lock.withLock { () -> CheckedContinuation<Void, Never>? in defer { gate = nil }; return gate }; g?.resume() }
    var isHolding: Bool { lock.withLock { gate != nil } }

    /// Yields now, or (when the session has not opened the stream yet) the moment it does.
    func yield(_ event: RoomStreamEvent) {
        let c = lock.withLock { () -> AsyncStream<RoomStreamEvent>.Continuation? in
            if continuation == nil { early.append(event) }
            return continuation
        }
        _ = c?.yield(event)
    }
    /// Ends the stream, now or (when the session has not opened it yet) the moment it does.
    func endStream() { lock.withLock { ended = true; return continuation }?.finish() }

    func page(project: String, since: Int?, before: Int?, limit: Int?) async throws -> RoomPage? {
        let hold = lock.withLock { () -> Bool in
            calls.append(PageCall(since: since, before: before, limit: limit))
            defer { gateArmed = false }
            return gateArmed
        }
        if hold { await withCheckedContinuation { c in lock.withLock { gate = c } } }
        let next = lock.withLock { () -> Result<RoomPage?, Error> in
            let i = min(calls.count - 1, script.count - 1)
            return i >= 0 ? script[i] : .success(nil)
        }
        return try next.get()
    }

    func stream(project: String) -> AsyncStream<RoomStreamEvent> {
        AsyncStream { c in
            let (done, held) = lock.withLock { () -> (Bool, [RoomStreamEvent]) in
                continuation = c
                defer { early = [] }
                return (ended, early)
            }
            for e in held { c.yield(e) }
            if done { c.finish() }
        }
    }

    func away(project: String, since: Int64?) async throws -> AwayDigest? { digest }
    func readState(project: String) async throws -> RoomReadState? { nil }

    /// Scripted thread answers and the sends a test made, for the panel's tests.
    var threads: [String: DuckThread] = [:]
    struct ThreadSend: Equatable { var projectId: String; var sessionId: String; var text: String; var quotePostId: String?; var clientNonce: String? }
    private var threadSends: [ThreadSend] = []
    var sentToThreads: [ThreadSend] { lock.withLock { threadSends } }
    func duckThread(projectId: String, sessionId: String) async throws -> DuckThread? { threads[sessionId] }
    func sendToDuckThread(projectId: String, sessionId: String, text: String, quotePostId: String?, clientNonce: String?) async throws -> DuckThreadSendResult {
        lock.withLock { threadSends.append(ThreadSend(projectId: projectId, sessionId: sessionId, text: text, quotePostId: quotePostId, clientNonce: clientNonce)) }
        return DuckThreadSendResult(queued: false)
    }
}

@MainActor
@Suite("Room session")
struct RoomSessionTests {
    private struct Boom: Error {}

    private func post(_ seq: Int) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .agent, id: "a1", name: "Claude"), kind: .message, level: .room, text: "t\(seq)", toSessionId: nil, at: Int64(seq) * 1000)
    }

    private func page(_ seqs: ClosedRange<Int>, latest: Int? = nil) -> RoomPage {
        RoomPage(posts: seqs.map(post), latestSeq: latest ?? seqs.upperBound)
    }

    private func session(_ fake: FakeRoomClient, clock: any BrokerClock = FakeClock(maxTicks: 1000), member: Bool = false) -> RoomSession {
        RoomSession(projectId: "pond", member: member, port: fake, clock: clock, engineUpdating: { _ in false })
    }

    private func ids(_ s: RoomSession) -> [String] { s.feed.rows.map(\.post.id) }

    /// Waits (yielding) until `condition` holds; the fake stream and gate resume on the main actor, so no real time passes.
    private func until(_ condition: () -> Bool) async {
        for _ in 0..<2000 where !condition() { await Task.yield() }
    }

    @Test func aReconnectCatchesUpWithoutDuplicateRows() async {
        let fake = FakeRoomClient()
        // First page 1...3; the catch-up since 3 answers 3...5 (3 came again).
        fake.answerPages(page(1...3), page(3...5))
        let s = session(fake)
        let run = Task { await s.run() }
        await until { s.phase == .ready && fake.pageCalls.count == 1 }
        fake.yield(.hello(latestSeq: 3))
        fake.yield(.post(post(4)))
        await until { s.feed.latestSeq == 4 }
        fake.yield(.reconnected)
        await until { s.feed.latestSeq == 5 }
        fake.endStream()
        await run.value
        #expect(ids(s) == ["p1", "p2", "p3", "p4", "p5"])
        #expect(fake.pageCalls.last == .init(since: 4, before: nil, limit: nil))
    }

    @Test func aLoadThatFailsTwiceThenLands() async {
        let fake = FakeRoomClient()
        fake.answer(.failure(Boom()), .failure(Boom()), .success(page(1...2)))
        let clock = FakeClock(maxTicks: 1000)
        let s = session(fake, clock: clock)
        let run = Task { await s.run() }
        await until { s.phase == .ready }
        fake.endStream()
        await run.value
        #expect(fake.pageCalls.count == 3)
        #expect(clock.recordedSleeps == [.seconds(3), .seconds(3)])
        #expect(s.feed.loaded)
        #expect(ids(s) == ["p1", "p2"])
    }

    @Test func aFailedLoadShowsFailedUntilTheRetryLands() async {
        let fake = FakeRoomClient()
        fake.answer(.failure(Boom()))
        let clock = ManualClock()
        let s = session(fake, clock: clock)
        let run = Task { await s.run() }
        await until { s.phase == .failed && clock.sleeping == 1 }
        #expect(s.phase == .failed)
        fake.answerPages(page(1...1))
        await s.retryLoad()
        #expect(s.phase == .ready)
        #expect(ids(s) == ["p1"])
        // The waiting follower finds the Room read and goes ready without a second read of its own.
        let reads = fake.pageCalls.count
        clock.advance(3)
        fake.endStream()
        await run.value
        #expect(fake.pageCalls.count == reads)
        #expect(s.phase == .ready)
    }

    @Test func warmAndRunNeverBothStart() async {
        let fake = FakeRoomClient()
        fake.answerPages(page(1...2))
        let s = session(fake)
        fake.holdNextPage()
        let run = Task { await s.run() }
        await until { fake.isHolding }
        // The follower is mid-read: a warm (or a second run) does nothing, so the host is read once.
        await s.warm()
        await s.warm()
        #expect(fake.pageCalls.count == 1)
        fake.release()
        await until { s.phase == .ready }
        await s.run()
        #expect(fake.pageCalls.count == 1)
        fake.endStream()
        await run.value
        #expect(fake.pageCalls.count == 1)
    }

    @Test func twoWarmsReadOnce() async {
        let fake = FakeRoomClient()
        fake.answerPages(page(1...2))
        let s = session(fake)
        fake.holdNextPage()
        let first = Task { await s.warm() }
        await until { fake.isHolding }
        await s.warm()
        fake.release()
        await first.value
        #expect(fake.pageCalls.count == 1)
        #expect(s.phase == .ready)
        #expect(ids(s) == ["p1", "p2"])
        // Loaded now: a warm only catches up since the newest.
        fake.answerPages(page(1...2), page(2...3))
        await s.warm()
        #expect(fake.pageCalls.last == .init(since: 2, before: nil, limit: nil))
        #expect(ids(s) == ["p1", "p2", "p3"])
    }

    @Test func aFailedOlderReadIsFlaggedAndTriedAgain() async {
        let fake = FakeRoomClient()
        let n = RoomSession.pageSize
        fake.answer(.success(page((n + 1)...(n * 2))), .failure(Boom()), .success(page(1...n)))
        let s = session(fake)
        await s.warm()
        await s.loadOlder()
        #expect(s.olderFailed)
        #expect(s.feed.rows.count == n)
        await s.loadOlder()
        #expect(!s.olderFailed)
        #expect(s.feed.rows.count == n * 2)
    }

    @Test func aMemberReadTakesTheOwnersLine() async {
        let fake = FakeRoomClient()
        fake.answerPages(RoomPage(posts: [post(1)], latestSeq: 1, ownerOffline: "Sam's Mac is offline", canPost: false))
        let s = session(fake, member: true)
        await s.warm()
        #expect(s.ownerOffline == "Sam's Mac is offline")
        #expect(!s.canPost)
    }
}

@Suite struct RoomSendingTests {
    // pending, failed, age (s), ownerReachable, member -> state
    private let table: [(Bool, Bool, Double, Bool, Bool, RoomSendState)] = [
        (false, false, 0, true, false, .sent),
        (false, false, 500, false, true, .sent),
        (true, false, 0, true, false, .sending),
        (true, false, 500, true, false, .sending),
        (true, false, 500, false, false, .sending),  // an Owner's own message never waits on the Owner
        (true, false, 1, true, true, .sending),
        (true, false, 59, true, true, .sending),
        (true, false, 60, true, true, .waitingForOwner),
        (true, false, 0, false, true, .waitingForOwner),
        (true, false, 1000, false, true, .waitingForOwner),
        (true, true, 0, true, true, .failed),
        (true, true, 100, false, true, .failed),
        (true, true, 0, true, false, .failed),
        (false, true, 0, true, false, .failed),
    ]

    private func person(_ seq: Int, _ text: String, at: Int64) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, name: "You"), kind: .message, level: .room, text: text, attachments: [], at: at)
    }

    @Test func retryAfterTheFirstSendArrivedResendsNothing() {
        var feed = RoomFeed(); feed.apply(page: RoomPage(posts: [], latestSeq: 0))
        let id = feed.addPending(text: "hello", level: .room, author: RoomAuthor(kind: .person, name: "You"), at: 10_000)
        feed.markFailed(pendingId: id)
        _ = feed.receive(person(1, "hello", at: 10_500))
        // The stream's copy lands on the failed row itself: it reads as sent, no second row.
        #expect(feed.pendingRow(id)?.failed == false)
        #expect(feed.pendingRow(id)?.pending == false)
        #expect(feed.rows.count == 1)
    }
}

@Suite struct RoomStatesTests {
    @Test func aFailedEarlierPageIsNotRetriedByScrolling() {
        #expect(RoomStates.autoLoadsOlder(hasMoreBefore: true, olderFailed: false))
        #expect(!RoomStates.autoLoadsOlder(hasMoreBefore: true, olderFailed: true))
        #expect(!RoomStates.autoLoadsOlder(hasMoreBefore: false, olderFailed: false))
    }
}

@Suite struct RoomCopyTests {
}

/// 05.18 stage B characterisation: the Room rules `PondRoomModel` and `PondRoomStore` followed inline (in the app target,
/// which tests cannot import), pinned as pure functions exactly as they were written there. They now live in SqueakMacCore
/// (`RoomStoreRules.swift`); `RoomStoreMovedRulesTests` holds the moved code to the pinned behaviour.
enum LegacyRoomRules {
    static func seenKey(_ projectId: String) -> String { "squeak.room.seenAt.\(projectId)" }
    /// `markSeen`: what is written, nil when nothing is.
    static func markToWrite(newest t: Int64?, stored: Int64?) -> Int64? {
        guard let t, t > (stored ?? 0) else { return nil }
        return t
    }
    static func clean(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    /// `send`: the two guards in order.
    static func accepts(text: String, attachmentCount: Int, member: Bool) -> Bool {
        let clean = clean(text)
        guard !clean.isEmpty || attachmentCount > 0 else { return false }
        guard !member || attachmentCount == 0 else { return false }
        return true
    }
    static let ownerAwayLine = "The Owner\u{2019}s Mac is offline; Ducks will pick this up when it\u{2019}s back"
    static func streamedOwner(_ line: String?) -> String? { line.map { $0.isEmpty ? ownerAwayLine : $0 } }
    static func queuedOwner(_ line: String?) -> String { line ?? ownerAwayLine }
}

@Suite struct RoomStoreLegacyRulesTests {
    @Test func aPostNeedsWordsOrAttachmentsAndAMemberSendsWordsOnly() {
        #expect(!LegacyRoomRules.accepts(text: "  \n", attachmentCount: 0, member: false))
        #expect(LegacyRoomRules.accepts(text: " hi ", attachmentCount: 0, member: false))
        #expect(LegacyRoomRules.accepts(text: "", attachmentCount: 2, member: false))
        #expect(!LegacyRoomRules.accepts(text: "hi", attachmentCount: 1, member: true))
        #expect(LegacyRoomRules.accepts(text: "hi", attachmentCount: 0, member: true))
        #expect(LegacyRoomRules.clean("\t hi there \n") == "hi there")
    }

}

@Suite struct RoomStoreMovedRulesTests {
}
