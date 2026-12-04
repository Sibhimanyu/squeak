import XCTest
@testable import SqueakMacCore

/// Regression: after switching pond A to pond B the pond body drew A's pan strip (cached in view state) under B's header.
@MainActor
final class PondKeyedTests: XCTestCase {
    private final class Strip { let key: String; init(key: String) { self.key = key } }

    func testEachPondGetsItsOwnValueAndNeverAnothers() {
        let strips = PondKeyed { Strip(key: $0) }
        let a = strips.value(for: "A")
        let b = strips.value(for: "B")
        XCTAssertEqual(a.key, "A")
        XCTAssertEqual(b.key, "B")
        XCTAssertFalse(a === b)
        // Switching A -> B -> A: the lookup by the key in hand always answers for that pond.
        XCTAssertTrue(strips.value(for: "A") === a)
        XCTAssertTrue(strips.value(for: "B") === b)
    }

    func testLookupMakesOncePerPondAndExistingNeverMakes() {
        var made: [String] = []
        let strips = PondKeyed { key -> Strip in made.append(key); return Strip(key: key) }
        XCTAssertNil(strips.existing(for: "A"))
        XCTAssertTrue(made.isEmpty)
        _ = strips.value(for: "A"); _ = strips.value(for: "A")
        XCTAssertEqual(made, ["A"])
        XCTAssertNotNil(strips.existing(for: "A"))
    }
}
