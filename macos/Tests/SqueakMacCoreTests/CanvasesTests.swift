import XCTest
@testable import SqueakMacCore

final class CanvasesTests: XCTestCase {
    private func board(_ id: String, _ w: Double = 1920, _ h: Double = 1080, at: Int64 = 1, bg: String? = nil) -> CanvasArtboardInfo {
        CanvasArtboardInfo(id: id, name: id.capitalized, width: w, height: h, background: bg, file: "/c/\(id).html", modifiedAt: at)
    }

    func testSummaryDecodesHostRow() throws {
        let json = #"{"canvases":[{"path":"/p/canvases/a.canvas","slug":"a","title":"Pitch","kind":"deck","artboards":6,"modifiedAt":1700000000000,"duckName":"Pip","branch":"b"},{"nope":1}]}"#
        struct L: Decodable { var canvases: [Failable<CanvasSummary>] }
        let rows = try JSONDecoder().decode(L.self, from: Data(json.utf8)).canvases.compactMap(\.value)
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows[0].title, "Pitch")
                XCTAssertEqual(rows[0].artboards, 6)
        XCTAssertEqual(rows[0].duckName, "Pip")
        XCTAssertEqual(rows[0].modifiedAt, Date(timeIntervalSince1970: 1_700_000_000))
    }

    func testDetailDecodesHostCanvas() throws {
        let json = #"{"path":"/p/a.canvas","canvas":{"version":1,"title":"Pitch","kind":"poster","artboards":[]},"artboards":[{"id":"title","name":"Title","width":1080,"height":1350,"file":"/p/a.canvas/artboards/title.html","modifiedAt":42}],"assetsModifiedAt":7}"#
        let d = try JSONDecoder().decode(CanvasDetail.self, from: Data(json.utf8))
        XCTAssertEqual(d.title, "Pitch")
                XCTAssertEqual(d.artboards.first?.size, CGSize(width: 1080, height: 1350))
        XCTAssertEqual(d.artboards.first?.modifiedAt, 42)
        XCTAssertEqual(d.assetsModifiedAt, 7)
    }

    func testOnlyChangedBoardsNeedRedrawing() {
        var detail = CanvasDetail(path: "/c", title: "T", artboards: [board("a"), board("b"), board("c")], assetsModifiedAt: 5)
        var drawn: [String: CanvasBoards.Stamp] = [:]
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), ["a", "b", "c"])
        for b in detail.artboards { drawn[b.id] = CanvasBoards.Stamp(b, assetsModifiedAt: 5) }
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), [])
        // A duck rewrites slide b.
        detail.artboards[1] = board("b", at: 2)
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), ["b"])
        // A resize and a background change count too.
        detail.artboards[1] = board("b", at: 1)
        detail.artboards[2] = board("c", 800, 600)
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), ["c"])
        detail.artboards[2] = board("c", bg: "#000")
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), ["c"])
        // A picture in assets/ changed: everything is stale.
        detail.artboards[2] = board("c")
        detail.assetsModifiedAt = 6
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), ["a", "b", "c"])
        // A new artboard is drawn alone; a deleted one is forgotten.
        detail.assetsModifiedAt = 5
        detail.artboards = [board("a"), board("d")]
        XCTAssertEqual(CanvasBoards.needingRender(drawn: drawn, detail: detail), ["d"])
        XCTAssertEqual(Set(CanvasBoards.pruned(drawn: drawn, detail: detail).keys), ["a"])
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
