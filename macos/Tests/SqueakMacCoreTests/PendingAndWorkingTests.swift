import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Working from the press")
struct OptimisticWorkTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func theSidebarModelReadsWorkingAtSendAndOnlyANewerIdleClearsIt() {
        let key = SessionKey(provider: "squeak", hostSessionId: "a")
        var s = HostSession(key: key, title: "t", state: .idle)
        var other = s; other.key = SessionKey(provider: "squeak", hostSessionId: "b")
        var w = OptimisticWork()
        #expect(OptimisticWork.overlay([s, other], work: [:], now: t0).map(\.state) == [.idle, .idle])
        w.begin(at: t0, baselineSeq: 10)
        #expect(OptimisticWork.overlay([s, other], work: [key: w], now: t0).map(\.state) == [.working, .idle])
        w.observe(status: .idle) // older idle
        #expect(OptimisticWork.overlay([s], work: [key: w], now: t0).first?.state == .working)
        s.state = .blocked
        #expect(OptimisticWork.overlay([s], work: [key: w], now: t0).first?.state == .blocked)
        w.observe(message: 11, role: .user)
        w.observe(status: .idle) // newer idle ends it
        #expect(!w.isStarted)
        #expect(OptimisticWork.overlay([HostSession(key: key, title: "t", state: .idle)], work: [key: w].filter { $0.value.isStarted }, now: t0).first?.state == .idle)
    }

    @Test func anOlderIdleNeverOverridesASendNewerThanIt() {
        var w = OptimisticWork()
        w.begin(at: t0, baselineSeq: 10)
        // the previous turn's idle arriving after the send: our own message (seq 11) has not been seen
        w.observe(status: .idle)
        w.observe(status: .error)
        #expect(w.resolve(host: .idle, now: t0.addingTimeInterval(1)) == .working)
        // the host shows our message, working, and only then the turn's end ends it
        w.observe(message: 9, role: .user) // an older row replayed: not ours
        w.observe(status: .idle)
        #expect(w.isStarted)
        w.observe(message: 11, role: .user)
        w.observe(status: .working)
        #expect(w.resolve(host: .idle, now: t0.addingTimeInterval(2)) == .working)
        w.observe(status: .idle)
        #expect(!w.isStarted)
        #expect(w.resolve(host: .idle, now: t0.addingTimeInterval(3)) == .idle)
    }

    @Test func aFailedSendRevertsAtOnce() {
        var w = OptimisticWork()
        w.begin(at: t0)
        w.failed()
        #expect(w.resolve(host: .idle, now: t0) == .idle)
    }

    @Test func aChatWaitingOnThePersonIsNeverOverridden() {
        var w = OptimisticWork()
        w.begin(at: t0)
        #expect(w.resolve(host: .blocked, now: t0) == .blocked)
    }

    @Test func aSendTheHostNeverAnsweredStopsCounting() {
        var w = OptimisticWork()
        w.begin(at: t0)
        #expect(w.resolve(host: .idle, now: t0.addingTimeInterval(OptimisticWork.cap - 1)) == .working)
        #expect(w.resolve(host: .idle, now: t0.addingTimeInterval(OptimisticWork.cap + 1)) == .idle)
    }

    @Test func aSecondSendKeepsTheFirstOnesStart() {
        var w = OptimisticWork()
        w.begin(at: t0, baselineSeq: 1)
        w.begin(at: t0.addingTimeInterval(30), baselineSeq: 9)
        #expect(w.sentAt == t0)
        #expect(w.baselineSeq == 1)
    }
}

@Suite("Queue stack")
struct NativePendingStackTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func item(_ id: String, _ text: String, _ state: NativePendingItem.State = .queued, at: TimeInterval, held: Bool = false, seq: Int? = nil) -> NativePendingItem {
        NativePendingItem(id: id, text: text, state: state, createdAt: t0.addingTimeInterval(at), held: held, seq: seq)
    }

    @Test func aSteerStaysOutOfTheTranscriptUntilConsumedThenShowsAtFullWeight() {
        var s = NativePendingStack()
        let rows = [
            ChatMessage(id: "native-1", role: .user, text: "go", state: .confirmed),
            ChatMessage(id: "native-2", role: .assistant, text: "working"),
            ChatMessage(id: "native-3", role: .user, text: "also this"),
        ]
        s.apply(.add(item("p1", "also this", .steering, at: 1, seq: 3)))
        #expect(s.cards.first?.kind == .steering)
        #expect(s.visible(rows).map(\.id) == ["native-1", "native-2"])
        // consumed: the card goes, the row is a plain transcript row where it was absorbed
        s.apply(.remove(id: "p1", consumed: true, seq: 3))
        #expect(s.cards.isEmpty)
        #expect(s.consumedSeqs == [3])
        #expect(s.visible(rows).map(\.id) == ["native-1", "native-2", "native-3"])
        #expect(SentBubble.look(rows[2]) == .taken)
    }

    @Test func aQueuedMessageIsNeverHiddenFromTheTranscriptByItsSeq() {
        var s = NativePendingStack()
        s.apply(.add(item("q", "later", .queued, at: 1, seq: 3)))
        #expect(s.visible([ChatMessage(id: "native-3", role: .user, text: "x")]).count == 1)
    }

}

@Suite("Overlay cache")
struct OverlayCacheTests {
}
