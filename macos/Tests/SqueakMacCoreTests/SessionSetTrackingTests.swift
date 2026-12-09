import XCTest
@testable import SqueakMacCore

final class SessionSetTrackingTests: XCTestCase {
    private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

    func testSwapWithSameCountIsAChange() {
        var t = RevisionTracker(SessionSetSignature(keys: [key("a"), key("b")]))
        XCTAssertTrue(t.update(SessionSetSignature(keys: [key("a"), key("c")])))
        XCTAssertEqual(t.revision, 1)
        XCTAssertFalse(t.update(SessionSetSignature(keys: [key("c"), key("a")])))
        XCTAssertEqual(t.revision, 1)
    }

    func testArchiveFlipIsAChangeWithSameKeys() {
        var t = RevisionTracker(SessionSetSignature(keys: [key("a")]))
        XCTAssertTrue(t.update(SessionSetSignature(keys: [key("a")], archived: [key("a")])))
    }

    func testDeltaNamesWhatLeftAndArrived() {
        let d = SessionSetDiff.delta(from: SessionSetSignature(keys: [key("a"), key("b")]), to: SessionSetSignature(keys: [key("b"), key("c")]))
        XCTAssertEqual(d.removed, [key("a")])
        XCTAssertEqual(d.added, [key("c")])
    }

}
