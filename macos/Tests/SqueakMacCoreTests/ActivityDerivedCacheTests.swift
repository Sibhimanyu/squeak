import XCTest

@testable import SqueakMacCore

final class ActivityDerivedCacheTests: XCTestCase {
    private func step(_ kind: String, _ text: String, at: Double = 0) -> ActivityStep {
        ActivityStep(kind: kind, text: text, at: Date(timeIntervalSince1970: at))
    }

    func testAStepEditedInPlaceRecomputes() {
        let cache = ActivityDerivedCache()
        var steps = [step("tool", "Read a.swift", at: 1), step("tool", "Run tests", at: 2), step("tool", "Edit b", at: 3)]
        _ = cache.listed(steps)
        steps[1].text = "Run tests (done)"
        XCTAssertEqual(cache.listed(steps)[1].text, "Run tests (done)")
        XCTAssertEqual(cache.computeCount, 2)
    }

    func testAnEqualCopyIsAHit() {
        let cache = ActivityDerivedCache()
        let steps = [step("tool", "a", at: 1)]
        _ = cache.listed(steps)
        _ = cache.listed(steps.map { $0 })
        XCTAssertEqual(cache.computeCount, 1)
    }

}
