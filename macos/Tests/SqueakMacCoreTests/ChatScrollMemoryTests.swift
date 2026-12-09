import XCTest

@testable import SqueakMacCore

final class ChatScrollMemoryTests: XCTestCase {
    private func snap(following: Bool = false, top: Double = 800, first: String? = "m1", last: String? = "m9") -> ChatScrollMemory.Snapshot {
        .init(following: following, fromTop: top, firstRow: first, lastRow: last)
    }

    func testMidScrollIsPutBackWhereItWas() {
        XCTAssertEqual(ChatScrollMemory.resolve(snap(), firstRow: "m1", lastRow: "m9"), .place(fromTop: 800, newBelow: false))
    }

    func testAChangedFirstRowCannotTrustTheDistance() {
        XCTAssertEqual(ChatScrollMemory.resolve(snap(), firstRow: "m0", lastRow: "m9"), .follow)
        XCTAssertEqual(ChatScrollMemory.resolve(snap(), firstRow: nil, lastRow: nil), .follow)
        XCTAssertEqual(ChatScrollMemory.resolve(snap(first: nil), firstRow: nil, lastRow: nil), .follow)
    }

    func testStoreKeepsPerChatAndEvictsTheOldest() {
        var memory = ChatScrollMemory(capacity: 2)
        memory.save(snap(top: 10), for: "a")
        memory.save(snap(top: 20), for: "b")
        XCTAssertEqual(memory.snapshot(for: "a")?.fromTop, 10)  // a is now the newest
        memory.save(snap(top: 30), for: "c")
        XCTAssertNil(memory.snapshot(for: "b"))
        XCTAssertEqual(memory.snapshot(for: "a")?.fromTop, 10)
        XCTAssertEqual(memory.snapshot(for: "c")?.fromTop, 30)
        XCTAssertNil(memory.snapshot(for: "never"))
        XCTAssertEqual(memory.count, 2)
    }

}
