import XCTest
@testable import SqueakMacCore

final class NewThreadLoadingTests: XCTestCase {
    func testTheSpinnerGivesUpOnlyWhileLoadingAndOnlyAfterTheLimit() {
        let start = Date(timeIntervalSince1970: 1_000)
        XCTAssertFalse(NewThreadLoading.shouldGiveUp(loading: true, since: start, now: start.addingTimeInterval(9.9)))
        XCTAssertTrue(NewThreadLoading.shouldGiveUp(loading: true, since: start, now: start.addingTimeInterval(10)))
        XCTAssertFalse(NewThreadLoading.shouldGiveUp(loading: false, since: start, now: start.addingTimeInterval(60)), "a loaded page has nothing to give up")
    }
}
