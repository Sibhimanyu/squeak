import XCTest
@testable import SqueakUI

final class DictationTests: XCTestCase {
    private func recording(base: String = "") -> Dictation {
        var d = Dictation()
        d.start(base: base)
        d.handle(.granted)
        return d
    }

    func testStartAsksForPermissionsThenRecords() {
        var d = Dictation()
        XCTAssertEqual(d.state, .idle)
        d.start(base: "hi")
        XCTAssertEqual(d.state, .requesting)
        XCTAssertTrue(d.isActive)
        d.handle(.granted)
        XCTAssertEqual(d.state, .recording)
    }

    func testDeniedKeepsTheReasonAndCanRetry() {
        var d = Dictation()
        d.start(base: "")
        d.handle(.denied(.microphone))
        XCTAssertEqual(d.state, .denied(.microphone))
        XCTAssertFalse(d.isActive)
        d.start(base: "")
        XCTAssertEqual(d.state, .requesting)
    }

    func testPartialsStreamIntoTheDraftAndReplaceEachOther() {
        var d = recording(base: "Fix the bug")
        d.handle(.partial("and"))
        XCTAssertEqual(d.liveText, "Fix the bug and")
        d.handle(.partial("and add a test"))
        XCTAssertEqual(d.liveText, "Fix the bug and add a test")
    }

    func testStopFinishesThenFinalWordEndsIt() {
        var d = recording()
        d.handle(.partial("hello wor"))
        d.handle(.stop)
        XCTAssertEqual(d.state, .finishing)
        d.handle(.final("hello world"))
        XCTAssertEqual(d.state, .idle)
        XCTAssertEqual(d.liveText, "hello world")
    }


    func testCancelDiscardsWhatWasHeardAndKeepsTheDraft() {
        var d = recording(base: "draft")
        d.handle(.partial("not wanted"))
        d.handle(.cancel)
        XCTAssertEqual(d.state, .idle)
        XCTAssertEqual(d.liveText, "draft")
    }







}
