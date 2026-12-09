import Foundation
import Observation
import Testing

@testable import SqueakMacCore

@Suite("Perf: caches, change-guarded writes, poll pacing")
struct PerfTests {
    @Test func memoRecomputesOnlyAfterInvalidateOrNewBucket() {
        let memo = Memo<Int>()
        var runs = 0
        func read(_ bucket: Int = 0) -> Int { memo.value(bucket: bucket) { runs += 1; return runs } }
        #expect(read() == 1)
        #expect(read() == 1)
        #expect(read() == 1)
        #expect(memo.recomputes == 1)
        memo.invalidate()
        #expect(read() == 2)
        #expect(read(1) == 3)  // the clock moved on
        #expect(read(1) == 3)
        #expect(memo.recomputes == 3)
    }

    @Test func keyedMemoComputesOncePerKeyUntilInvalidated() {
        let memo = KeyedMemo<String, String>()
        var runs = 0
        func read(_ k: String) -> String { memo.value(k) { runs += 1; return k.uppercased() } }
        _ = read("a"); _ = read("a"); _ = read("b"); _ = read("b")
        #expect(runs == 2)
        memo.invalidate("a")
        _ = read("a"); _ = read("b")
        #expect(runs == 3)
        memo.invalidate()
        _ = read("a"); _ = read("b")
        #expect(runs == 5)
    }

    final class Counter: @unchecked Sendable { var n = 0 }

    @Observable final class Box {
        var value = 1
        var wakes = 0
    }

    @Test func changeGuardedWriteDoesNotWakeObserversOnEqualValue() {
        let box = Box()
        let counter = Counter()
        func watch() {
            withObservationTracking { _ = box.value } onChange: { counter.n += 1 }
        }
        var woke: Int { counter.n }
        watch()
        #expect(publishIfChanged(box, \.value, 1) == false)
        #expect(woke == 0)
        #expect(publishIfChanged(box, \.value, 2))
        #expect(woke == 1)
        watch()
        #expect(publishIfChanged(box, \.value, 2) == false)
        #expect(woke == 1)
    }

    @MainActor @Test func loopDoesNotReadWhileHiddenAndReadsAtOnceOnReturn() async throws {
        let gate = PollPresenceGate(.hidden)
        var ticks = 0
        let task = Task { @MainActor in
            await PollLoop.run(gate: gate, base: { 100 }, max: 100, sleep: { _ in try? await Task.sleep(for: .seconds(100)) }) {
                ticks += 1
                return true
            }
        }
        try await Task.sleep(for: .milliseconds(80))
        #expect(ticks == 0)
        gate.set(.active)
        try await Task.sleep(for: .milliseconds(80))
        #expect(ticks == 1)
        task.cancel()
    }

    @MainActor @Test func loopBacksOffWhileNothingChanges() async throws {
        let gate = PollPresenceGate(.active)
        var waits: [TimeInterval] = []
        let task = Task { @MainActor in
            await PollLoop.run(gate: gate, base: { 2 }, max: 30, sleep: { waits.append($0); await Task.yield() }) { false }
        }
        while waits.count < 6 { try await Task.sleep(for: .milliseconds(5)) }
        task.cancel()
        let first = Array(waits.prefix(6))
        #expect(first == first.sorted())
        #expect(first.last! > first.first!)
        #expect(first.allSatisfy { $0 <= 30 })
    }
}

@Suite("Perf: throttle")
struct PollThrottleTests {

}

@Suite("Perf: an unchanged poll publishes nothing")
struct PollDiffTests {
    @Observable final class Store { var sessions: [HostSession] = [] }

    private func session(_ n: Int, title: String = "t") -> HostSession {
        HostSession(key: SessionKey(provider: "squeak", hostSessionId: "s\(n)"), title: "\(title)\(n)", state: .finished)
    }

    @Test func samePollTwiceWakesNobodyAndOneChangedSessionWakesOnce() {
        let store = Store()
        let list = (0..<200).map { session($0) }
        #expect(publishIfChanged(store, \.sessions, list))
        final class Counter: @unchecked Sendable { var n = 0 }
        let counter = Counter()
        func watch() { withObservationTracking { _ = store.sessions } onChange: { counter.n += 1 } }
        watch()
        // A poll that decodes to an equal list (a fresh array, fresh values) changes nothing.
        #expect(!publishIfChanged(store, \.sessions, (0..<200).map { session($0) }))
        #expect(counter.n == 0)
        var next = list
        next[37].title = "renamed"
        #expect(publishIfChanged(store, \.sessions, next))
        #expect(counter.n == 1)
    }

}
