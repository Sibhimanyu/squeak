import Foundation
import Testing

@testable import SqueakMacCore

// One width rule for the Room and the chat tab, and the Room rail's Shelf.
@Suite("Content column")
struct ContentColumnTests {
    private let rail = Tokens.Workbench.inspectorWidth

    @Test func fitsAtTheIdealWidthWhenThereIsRoom() {
        #expect(ContentColumn.width(available: 1440) == 780)
        #expect(ContentColumn.width(available: 1100) == 780)
        #expect(ContentColumn.width(available: 780 + 64) == 780)
    }

    @Test func shrinksToFitThenHoldsAtTheMinimum() {
        #expect(ContentColumn.width(available: 843) == 779)
        #expect(ContentColumn.width(available: 700) == 636)
        #expect(ContentColumn.width(available: 624) == 560)
        #expect(ContentColumn.width(available: 500) == 560)
        #expect(ContentColumn.width(available: 0) == 560)
    }

    @Test func beside340RailTheSameMathSeesWhatIsLeft() {
        func col(_ pane: Double, rail: Double) -> Double { ContentColumn.width(available: ContentColumn.available(pane: pane, rail: rail)) }
        #expect(col(1440, rail: 0) == 780 && col(1440, rail: rail) == 780)
        #expect(col(1100, rail: 0) == 780 && col(1100, rail: rail) == 696)
        #expect(col(900, rail: 0) == 780 && col(900, rail: rail) == 560)
        #expect(col(700, rail: 0) == 636 && col(700, rail: rail) == 560)
        #expect(col(500, rail: 0) == 560 && col(500, rail: rail) == 560)
        #expect(ContentColumn.available(pane: 300, rail: rail) == 0)
    }

    @Test func theColumnPlusItsGuttersNeverExceedsRoomUnlessAtTheMinimum() {
        for avail in stride(from: 700.0, through: 1600, by: 25) {
            #expect(ContentColumn.frameMax(available: avail) <= avail || avail < 560 + 64)
        }
        #expect(ContentColumn.frameMax(available: 0) == 780 + 64)
    }

    @Test func roomAndChatAgree() {
        for pane in [1440.0, 1100, 900, 700, 500] {
            let chat = ContentColumn.width(available: pane)
            // The Room's text column is its frame less the side inset on each side.
            let inset = RoomChannel.sideInset(paneWidth: pane)
            let room = RoomChannel.columnMax(sideInset: inset, paneWidth: pane) - 2 * inset
            #expect(room == chat)
        }
        #expect(RoomChannel.columnMax(sideInset: 24, paneWidth: 0) == 780 + 48)
        #expect(RoomChannel.columnMax(sideInset: 24) == 780 + 48)
    }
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

    @Test func kindWordsIconsAndOpening() {
        #expect(ShelfKind.allCases.map(\.label) == ["Canvas", "Screenshot", "Pull request", "Release"])
        #expect(Set(ShelfKind.allCases.map(\.iconName)).count == 4)
        func item(_ kind: ShelfKind, _ url: String?) -> ShelfItem { ShelfItem(id: "i", kind: kind, title: "t", url: url, cardId: "c", at: 1) }
        #expect(item(.pr, "https://github.com/x/y/pull/1").openURL != nil)
        #expect(item(.release, "https://example.com/r").openURL != nil)
        #expect(item(.pr, nil).openURL == nil)
        #expect(item(.canvas, "https://example.com").openURL == nil)
        #expect(item(.pr, "file:///etc/passwd").openURL == nil)
    }

    @Test func theRailHasPeopleAndShelfOnly() {
        #expect(RoomRailSections.sections == [.people, .shelf])
    }
}
