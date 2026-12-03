import XCTest
@testable import SqueakMacCore

final class CanvasArtboardOpsTests: XCTestCase {
    func testPresetsAreOnlySizeShortcuts() {
        let all = ArtboardPresets.all
        XCTAssertEqual(all.first?.detail, "1920 \u{00D7} 1080")
        XCTAssertEqual(Set(all.map(\.id)).count, all.count)
        XCTAssertTrue(all.allSatisfy { (16...8000).contains($0.width) && (16...8000).contains($0.height) })
    }

    func testMovingAPadOnePlace() {
        let ids = ["a", "b", "c"]
        XCTAssertEqual(CanvasOrder.shifted(ids, id: "b", by: -1), ["b", "a", "c"])
        XCTAssertEqual(CanvasOrder.shifted(ids, id: "b", by: 1), ["a", "c", "b"])
        XCTAssertEqual(CanvasOrder.shifted(ids, id: "a", by: -1), ids)
        XCTAssertEqual(CanvasOrder.shifted(ids, id: "c", by: 1), ids)
        XCTAssertEqual(CanvasOrder.shifted(ids, id: "zzz", by: 1), ids)
    }

    func testReorderingFollowsSwiftUIsMoveMeaning() {
        let ids = ["a", "b", "c", "d"]
        XCTAssertEqual(CanvasOrder.moved(ids, from: 0, to: 3), ["b", "c", "a", "d"])
        XCTAssertEqual(CanvasOrder.moved(ids, from: 0, to: 4), ["b", "c", "d", "a"])
        XCTAssertEqual(CanvasOrder.moved(ids, from: 3, to: 0), ["d", "a", "b", "c"])
        XCTAssertEqual(CanvasOrder.moved(ids, from: 2, to: 1), ["a", "c", "b", "d"])
        // Dropping a row where it already sits (or just after itself) changes nothing, and so does a bad index.
        XCTAssertEqual(CanvasOrder.moved(ids, from: 1, to: 1), ids)
        XCTAssertEqual(CanvasOrder.moved(ids, from: 1, to: 2), ids)
        XCTAssertEqual(CanvasOrder.moved(ids, from: 9, to: 0), ids)
        XCTAssertEqual(CanvasOrder.moved(ids, from: 0, to: 9), ids)
    }

    func testDeleteKeepsASelectionAndNeverTheLastBoard() {
        XCTAssertEqual(CanvasOrder.selectionAfterDelete(index: 1, remaining: 3), 1)
        XCTAssertEqual(CanvasOrder.selectionAfterDelete(index: 3, remaining: 3), 2)
        XCTAssertEqual(CanvasOrder.selectionAfterDelete(index: 0, remaining: 0), 0)
        XCTAssertFalse(ArtboardMenu.canDelete(count: 1))
        XCTAssertTrue(ArtboardMenu.canDelete(count: 2))
    }

    func testListOperationsBecomeTheHostsBodies() {
        XCTAssertEqual(CanvasOp.add(name: "Two", width: 1600, height: 900).body,
                       .object(["op": .string("add"), "name": .string("Two"), "width": .number(1600), "height": .number(900)]))
        XCTAssertEqual(CanvasOp.add(name: nil, width: nil, height: nil).body, .object(["op": .string("add")]))
        XCTAssertEqual(CanvasOp.rename(id: "a", name: "B").body, .object(["op": .string("rename"), "id": .string("a"), "name": .string("B")]))
        XCTAssertEqual(CanvasOp.reorder(["b", "a"]).body, .object(["op": .string("reorder"), "order": .array([.string("b"), .string("a")])]))
        XCTAssertEqual(CanvasOp.delete(id: "a").body, .object(["op": .string("delete"), "id": .string("a")]))
        XCTAssertEqual(CanvasOp.duplicate(id: "a").body, .object(["op": .string("duplicate"), "id": .string("a")]))
        XCTAssertEqual(CanvasOp.resize(id: "a", width: 5, height: 6).body,
                       .object(["op": .string("resize"), "id": .string("a"), "width": .number(5), "height": .number(6)]))
    }
}
