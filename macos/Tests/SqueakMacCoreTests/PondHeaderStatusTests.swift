import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PondHeaderStatusTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func aBackgroundReadStaysQuietUntilItIsSlow() {
        var tracker = PondReadTracker()
        tracker.begin("a", byPerson: false, now: t0)
        #expect(tracker.isReading("a") && !tracker.isShown("a", now: t0))
        #expect(!tracker.isShown("a", now: t0.addingTimeInterval(4.9)))
        #expect(tracker.isShown("a", now: t0.addingTimeInterval(5.1)))
        #expect(tracker.showsAt("a") == t0.addingTimeInterval(5))
        tracker.end("a")
        #expect(!tracker.isReading("a") && !tracker.isShown("a", now: t0.addingTimeInterval(9)))
    }

    @Test func aReadThePersonStartedShowsAtOnceAndAPollDoesNotDowngradeIt() {
        var tracker = PondReadTracker()
        tracker.begin("a", byPerson: true, now: t0)
        #expect(tracker.isShown("a", now: t0) && tracker.showsAt("a") == nil)
        tracker.begin("a", byPerson: false, now: t0.addingTimeInterval(3))
        #expect(tracker.reads["a"]?.since == t0 && tracker.isShown("a", now: t0))
    }

    @Test func aQuietReadBecomesPersonalWhenThePersonAsksToo() {
        var tracker = PondReadTracker()
        tracker.begin("a", byPerson: false, now: t0)
        tracker.begin("a", byPerson: true, now: t0.addingTimeInterval(0.2))
        #expect(tracker.isShown("a", now: t0.addingTimeInterval(0.2)))
    }

    @Test func refreshingShowsOnlyWhenTheReadIsShown() {
        #expect(PondHeaderStatus.make(access: "a", local: false, freshness: .refreshing, readShown: false).indicator == .none)
        #expect(PondHeaderStatus.make(access: "a", local: false, freshness: .refreshing, readShown: true).indicator == .refreshing)
        #expect(PondHeaderStatus.make(access: "a", local: false, freshness: .reading, readShown: false).indicator == .none)
    }

    @Test func problemsAreAlwaysInTheSlotWithTheirWordsOnHover() {
        let stale = PondHeaderStatus.make(access: "a", local: false, freshness: .stale, readShown: false)
        guard case .problem(let help) = stale.indicator else { Issue.record("not a problem"); return }
        #expect(help.contains("Can\u{2019}t reach the pond right now"))
        guard case .retry = PondHeaderStatus.make(access: "a", local: false, freshness: .couldntRead, readShown: false).indicator else { Issue.record("no retry"); return }
    }
}

@Suite("Pond read coalescing")
struct PondReadGateTests {
    @Test func refreshingWithDataHasNoStrip() {
        #expect(PondFreshness.refreshing.line == nil)
        #expect(PondHeaderStatus.make(access: "a", local: true, freshness: .refreshing, readShown: false).indicator == .none)
    }

    @Test func gateNeverRunsTwoReadsAndFoldsRequests() {
        var g = PondReadGate()
        let first = g.request("p"), second = g.request("p"), third = g.request("p"), other = g.request("q")
        #expect(first && !second && !third && other)
        let again = g.finish("p"), done = g.finish("p")
        #expect(again && !done)
        let reopened = g.request("p")
        #expect(reopened)
    }
}
