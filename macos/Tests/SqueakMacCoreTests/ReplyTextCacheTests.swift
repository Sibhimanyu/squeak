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

    private func isBlocks(_ plan: ReplyTextPlan) -> Bool { if case .blocks = plan { true } else { false } }

    func testMessagesWithBlocksAreParsedIntoBlocks() {
        for text in ["Steps:\n- one\n- two", "```swift\nlet a = 1\n```", "# Title\nbody", "1. first\n2. second", "> quoted", "| a | b |\n| - | - |\n| 1 | 2 |"] {
            XCTAssertTrue(isBlocks(ReplyTextPlan.parse(text)), text)
        }
        XCTAssertFalse(isBlocks(ReplyTextPlan.parse("A version 2.46 note. Not a list.")))
    }

    func testBlocksCarryEveryKindAndAreParsedOnce() {
        let cache = ReplyTextCache()
        let md = "## Result\n\nIt is **done** and `x.swift:3` changed, see [docs](https://example.com/a).\n\n- one\n- two\n\n1. first\n\n> quoted\n\n```swift\nlet a = 1\n```\n\n| a | b |\n| :- | -: |\n| 1 | 2 |\n\n---"
        guard case .blocks(let blocks) = cache.plan(id: "m", text: md) else { return XCTFail("blocks") }
        _ = cache.plan(id: "m", text: md)
        XCTAssertEqual(cache.parses, 1, "a row scrolling back parses nothing")
        guard case .heading(let level, let h) = blocks[0], case .paragraph(let p) = blocks[1] else { return XCTFail("heading, paragraph") }
        XCTAssertEqual(level, 2)
        XCTAssertEqual(String(h.characters), "Result")
        XCTAssertEqual(String(p.characters), "It is done and x.swift:3 changed, see docs.")
        XCTAssertEqual(p.runs.filter { $0.inlinePresentationIntent?.contains(.stronglyEmphasized) == true }.count, 1)
        XCTAssertEqual(p.runs.compactMap(\.link).map(\.absoluteString), ["https://example.com/a"])
        XCTAssertTrue(blocks.contains { if case .listItem(let m, _, _) = $0 { m == "\u{2022}" } else { false } })
        XCTAssertTrue(blocks.contains { if case .listItem(let m, _, _) = $0 { m == "1." } else { false } })
        XCTAssertTrue(blocks.contains { if case .quote = $0 { true } else { false } })
        XCTAssertTrue(blocks.contains { if case .code(let l, let c) = $0 { l == "swift" && c == "let a = 1" } else { false } })
        XCTAssertTrue(blocks.contains { if case .rule = $0 { true } else { false } })
        guard case .table(let header, let aligns, let rows)? = blocks.first(where: { if case .table = $0 { true } else { false } }) else { return XCTFail("table") }
        XCTAssertEqual(header.map { String($0.characters) }, ["a", "b"])
        XCTAssertEqual(aligns, [.leading, .trailing])
        XCTAssertEqual(rows.map { $0.map { String($0.characters) } }, [["1", "2"]])
    }

    func testOnlyWebAddressesAreLinks() {
        guard case .blocks(let blocks) = ReplyTextPlan.parse("- [x](file:///etc/passwd) and [y](javascript:alert(1))"), case .listItem(_, _, let a) = blocks[0] else { return XCTFail() }
        XCTAssertTrue(a.runs.compactMap(\.link).isEmpty, "a non-web destination stays words")
    }

    func testTheCacheIsBounded() {
        let cache = ReplyTextCache(limit: 3)
        for i in 0..<5 { _ = cache.plan(id: "m\(i)", text: "t\(i)") }
        _ = cache.plan(id: "m4", text: "t4")
        XCTAssertEqual(cache.parses, 5)
    }
}
