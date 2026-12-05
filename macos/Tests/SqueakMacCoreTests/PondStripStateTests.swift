import XCTest
@testable import SqueakMacCore

/// Regressions for the Room that ignored clicks and the switch that disagreed with the visible page.
final class PondStripStateTests: XCTestCase {
    /// A Room that ignored a swipe because something "covered" the pages: only an item or the New duck page covers them now.
    func testSwipeFromTheRoomLandsWhenNothingCoversThePages() {
        var c = PondCentre(page: .room)
        c.swipe(to: .dashboard)
        XCTAssertEqual(c.page, .dashboard)
        XCTAssertEqual(c.switchSelection, .dashboard)
    }

    func testSwipeIsIgnoredWhileAnItemCoversThePages() {
        var c = PondCentre(page: .room, item: TabItem(.notebook, "n"))
        c.swipe(to: .dashboard)
        XCTAssertEqual(c.page, .room)
        XCTAssertNil(c.switchSelection)
    }

    /// The visible page must always take clicks, the off-screen one never.
    func testOnlyTheShownPageTakesClicks() {
        XCTAssertTrue(PondStripPlan.takesClicks(page: .dashboard, drawn: 0))
        XCTAssertFalse(PondStripPlan.takesClicks(page: .room, drawn: 0))
        XCTAssertTrue(PondStripPlan.takesClicks(page: .room, drawn: 1))
        XCTAssertFalse(PondStripPlan.takesClicks(page: .dashboard, drawn: 1))
    }

    func testMidSwipeHandsClicksToExactlyOnePage() {
        for p in [0.0, 0.2, 0.3, 0.5, 0.7, 0.8, 1.0] {
            XCTAssertNotEqual(PondStripPlan.takesClicks(page: .dashboard, drawn: p), PondStripPlan.takesClicks(page: .room, drawn: p))
        }
    }
}
