import SqueakCore
import XCTest
@testable import SqueakUI

final class SettleStateTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }

    func testNotSettledUntilHalfASecondAfterAppearing() {
        let s = SettleState(appearedAt: t0)
        XCTAssertFalse(s.isSettled(at: at(0)))
        XCTAssertFalse(s.isSettled(at: at(0.49)))
        XCTAssertTrue(s.isSettled(at: at(0.5)))
    }

    func testLayoutChangeRestartsTheWait() {
        var s = SettleState(appearedAt: t0)
        s.layoutChanged(at: at(0.4))
        XCTAssertFalse(s.isSettled(at: at(0.8)))
        XCTAssertTrue(s.isSettled(at: at(0.9)))
    }


    func testNeverSettledWhileScrolling() {
        var s = SettleState(appearedAt: t0)
        s.scrollChanged(scrolling: true, at: at(1))
        XCTAssertNil(s.settledAt)
        XCTAssertFalse(s.isSettled(at: at(60)))
    }


}

final class UpdateCoalescerTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func testABurstSharesOneFlush() {
        var c = UpdateCoalescer()
        XCTAssertEqual(c.offer(at: t0), .schedule(t0.addingTimeInterval(0.15)))
        XCTAssertEqual(c.offer(at: t0.addingTimeInterval(0.05)), .pending(t0.addingTimeInterval(0.15)))
        XCTAssertEqual(c.offer(at: t0.addingTimeInterval(0.1)), .pending(t0.addingTimeInterval(0.15)))
        c.flushed()
        XCTAssertEqual(c.offer(at: t0.addingTimeInterval(1)), .schedule(t0.addingTimeInterval(1.15)))
    }

    func testUrgentFlushesAtOnceAndClearsTheWait() {
        var c = UpdateCoalescer()
        _ = c.offer(at: t0)
        XCTAssertEqual(c.offer(at: t0.addingTimeInterval(0.01), urgent: true), .now)
        XCTAssertNil(c.deadline)
    }
}

@MainActor

final class ChatRevealTests: XCTestCase {

    func testShownOnceHeightHeldStill() {
        var reveal = ChatReveal()
        reveal.sample(height: 300, ready: true, at: 0)
        XCTAssertFalse(reveal.decide(at: 0.05))
        XCTAssertTrue(reveal.decide(at: 0.08))
    }



    func testCapShowsAChatThatKeepsGrowing() {
        var reveal = ChatReveal()
        var t = 0.0
        var h = 300.0
        while t < 0.49 { reveal.sample(height: h, ready: true, at: t); XCTAssertFalse(reveal.decide(at: t)); t += 0.03; h += 20 }
        reveal.sample(height: h, ready: true, at: 0.5)
        XCTAssertTrue(reveal.decide(at: 0.5))
    }


}
