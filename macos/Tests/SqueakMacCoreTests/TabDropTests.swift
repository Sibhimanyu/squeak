import XCTest
@testable import SqueakMacCore

final class TabDropTests: XCTestCase {
    private let order = ["a", "b", "c", "d"]

    func testLeftHalfLandsBeforeAndRightHalfAfter() {
        XCTAssertEqual(TabDrop.landing(in: order, dragged: "d", over: "b", x: 10, width: 100), .init(anchor: "b", side: .before))
        XCTAssertEqual(TabDrop.landing(in: order, dragged: "a", over: "c", x: 90, width: 100), .init(anchor: "c", side: .after))
    }

    func testOwnSlotIsANoOp() {
        XCTAssertNil(TabDrop.landing(in: order, dragged: "b", over: "b", x: 10, width: 100))
        XCTAssertNil(TabDrop.landing(in: order, dragged: "b", over: "b", x: 90, width: 100))
    }

    func testEndsOfTheStrip() {
        XCTAssertEqual(TabDrop.landing(in: order, dragged: "b", over: "d", x: 99, width: 100), .init(anchor: "d", side: .after))
        XCTAssertEqual(TabDrop.landing(in: order, dragged: "c", over: "a", x: 1, width: 100), .init(anchor: "a", side: .before))
        // The last tab dropped after itself, or the first before itself, is nothing to do.
        XCTAssertNil(TabDrop.landing(in: order, dragged: "d", over: "d", x: 99, width: 100))
        XCTAssertNil(TabDrop.landing(in: order, dragged: "a", over: "b", x: 1, width: 100))
    }

    func testATabFromAnotherStripAlwaysLands() {
        XCTAssertEqual(TabDrop.landing(in: order, dragged: "z", over: "b", x: 10, width: 100), .init(anchor: "b", side: .before))
        XCTAssertEqual(TabDrop.landing(in: order, dragged: nil, over: "b", x: 90, width: 100), .init(anchor: "b", side: .after))
    }

    func testApplyingMatchesTheLanding() {
        XCTAssertEqual(TabDrop.applying(.init(anchor: "b", side: .after), moving: "a", in: order), ["b", "a", "c", "d"])
        XCTAssertEqual(TabDrop.applying(.init(anchor: "b", side: .before), moving: "d", in: order), ["a", "d", "b", "c"])
        XCTAssertEqual(TabDrop.applying(.init(anchor: "d", side: .after), moving: "a", in: order), ["b", "c", "d", "a"])
        XCTAssertEqual(TabDrop.applying(.init(anchor: "a", side: .before), moving: "c", in: order), ["c", "a", "b", "d"])
    }

    func testKeyboardStepMovesOnePlaceAndStopsAtTheEnds() {
        XCTAssertEqual(TabDrop.step(in: order, tab: "c", by: -1), .init(anchor: "b", side: .before))
        XCTAssertEqual(TabDrop.step(in: order, tab: "c", by: 1), .init(anchor: "d", side: .after))
        XCTAssertNil(TabDrop.step(in: order, tab: "a", by: -1))
        XCTAssertNil(TabDrop.step(in: order, tab: "d", by: 1))
        XCTAssertNil(TabDrop.step(in: order, tab: "z", by: 1))
        let l = TabDrop.step(in: order, tab: "c", by: -1)!
        XCTAssertEqual(TabDrop.applying(l, moving: "c", in: order), ["a", "c", "b", "d"])
    }

    // MARK: Saved strip

    // MARK: Fit

}

@MainActor final class DockSiblingsTests: XCTestCase {
}
