import XCTest
@testable import SqueakMacCore

final class ReplyTextCacheTests: XCTestCase {
    func testAMessageIsParsedOnceAndReused() {
        let cache = ReplyTextCache()
        let a = cache.plan(id: "m1", text: "Found it. The **footer** is `pinned`.\n\nSecond paragraph.")
        let b = cache.plan(id: "m1", text: "Found it. The **footer** is `pinned`.\n\nSecond paragraph.")
        XCTAssertEqual(cache.parses, 1, "scrolling a row back into view parses nothing")
        XCTAssertEqual(a, b)
        guard case .paragraphs(let paragraphs) = a else { return XCTFail() }
        XCTAssertEqual(paragraphs.count, 2)
        XCTAssertEqual(String(paragraphs[0].characters), "Found it. The footer is pinned.")
    }

    func testChangedContentUnderTheSameIdIsParsedAgain() {
        let cache = ReplyTextCache()
        _ = cache.plan(id: "native-streaming", text: "Hel")
        let grown = cache.plan(id: "native-streaming", text: "Hello there")
        XCTAssertEqual(cache.parses, 2)
        guard case .paragraphs(let p) = grown else { return XCTFail() }
        XCTAssertEqual(String(p[0].characters), "Hello there")
        _ = cache.plan(id: "native-streaming", text: "Hello there")
        XCTAssertEqual(cache.parses, 2)
    }

    func testMessagesWithBlocksStayRich() {
        for text in ["Steps:\n- one\n- two", "```swift\nlet a = 1\n```", "# Title\nbody", "1. first\n2. second", "> quoted", "| a | b |"] {
            XCTAssertEqual(ReplyTextPlan.parse(text), .rich, text)
        }
        XCTAssertNotEqual(ReplyTextPlan.parse("A version 2.46 note. Not a list."), .rich)
    }

    func testTheCacheIsBounded() {
        let cache = ReplyTextCache(limit: 3)
        for i in 0..<5 { _ = cache.plan(id: "m\(i)", text: "t\(i)") }
        _ = cache.plan(id: "m4", text: "t4")
        XCTAssertEqual(cache.parses, 5)
    }
}
