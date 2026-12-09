import Foundation
import Testing

@testable import SqueakMacCore

// One width rule for the Room and the chat tab, and the Room rail's Shelf.
@Suite("Content column")
struct ContentColumnTests {
    private let rail = Tokens.Workbench.inspectorWidth

}

@Suite("Room shelf")
struct RoomShelfTests {
    private func page(_ json: String) throws -> RoomPage {
        try JSONDecoder().decode(RoomPage.self, from: Data(json.utf8))
    }

    @Test func decodesTheShelfContract() throws {
        let p = try page("""
        {"posts":[],"latestSeq":0,"threads":[],"shelf":[
          {"id":"a","kind":"canvas","title":"Plan","cardId":"c1","at":1000},
          {"id":"b","kind":"pr","title":"Fix","url":"https://github.com/x/y/pull/1","thumb":"https://x/t.png","cardId":"c2","at":3000},
          {"id":"c","kind":"hologram","title":"Unknown kind is skipped","cardId":"c3","at":4000},
          {"id":"d","kind":"release","title":"v1","cardId":"c4","at":2000}]}
        """)
        #expect(p.shelf?.map(\.id) == ["a", "b", "d"])
        #expect(p.shelf?[1].url == "https://github.com/x/y/pull/1" && p.shelf?[1].thumb == "https://x/t.png")
        #expect(p.shelf?[0].url == nil && p.shelf?[0].cardId == "c1")
    }

    @Test func absentShelfIsEmpty() throws {
        let p = try page(#"{"posts":[],"latestSeq":0,"threads":[]}"#)
        #expect(p.shelf == nil)
        var feed = RoomFeed()
        feed.apply(page: p)
        #expect(feed.shelf.isEmpty)
    }

    @Test func newestFirstTiesByIdAndDedupeKeepsNewest() {
        func item(_ id: String, _ at: Double, _ title: String = "") -> ShelfItem { ShelfItem(id: id, kind: .canvas, title: title, cardId: "c", at: at) }
        let out = RoomShelf.ordered([item("b", 10), item("a", 10), item("c", 30), item("a", 5, "old"), item("d", 20), item("c", 40, "newer")])
        #expect(out.map(\.id) == ["c", "d", "a", "b"])
        #expect(out.first?.title == "newer" && out.first?.at == 40)
        #expect(RoomShelf.ordered([]).isEmpty)
    }

    @Test func theFeedKeepsTheNewestPagesShelfInOrder() throws {
        var feed = RoomFeed()
        feed.apply(page: try page(#"{"posts":[],"latestSeq":0,"threads":[],"shelf":[{"id":"a","kind":"canvas","title":"A","cardId":"c","at":1}]}"#))
        feed.apply(page: try page(#"{"posts":[],"latestSeq":0,"threads":[],"shelf":[{"id":"a","kind":"canvas","title":"A","cardId":"c","at":1},{"id":"z","kind":"screenshot","title":"Z","cardId":"c","at":9}]}"#))
        #expect(feed.shelf.map(\.id) == ["z", "a"])
        // A page without a shelf leaves it alone.
        feed.apply(page: try page(#"{"posts":[],"latestSeq":0,"threads":[]}"#))
        #expect(feed.shelf.map(\.id) == ["z", "a"])
    }

}
