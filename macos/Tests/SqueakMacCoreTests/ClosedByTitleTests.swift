import Foundation
import Testing

@testable import SqueakMacCore

/// A Closed Duck is known by its name; with none (a nameless import) by its chat title.
@Suite struct ClosedByTitleTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func ms(_ ago: TimeInterval) -> Int64 { Int64((now.timeIntervalSince1970 - ago) * 1000) }

    @Test func decodesTitleAndSummaryAndNullName() throws {
        let json = #"{"id":"d1","name":null,"open":false,"chatTitle":"Zoom Marketplace review fixes","lastSummary":"Fixed the three review comments.","lastActiveAt":1}"#
        let d = try PondRowJSON.duck(json)
        #expect(d.chatTitle == "Zoom Marketplace review fixes" && d.lastSummary == "Fixed the three review comments." && d.isOpen == false)
        let bare = try PondRowJSON.duck(#"{"id":"d2","open":false}"#)
        #expect(bare.chatTitle == nil && bare.lastSummary == nil)
    }

    @Test func searchFindsClosedDucksByNameTitleAndSummary() {
        let ducks = [
            PondDuck(id: "a", name: "Pip", isOpen: false, lastActiveAt: ms(10), chatTitle: "Zoom Marketplace review fixes", lastSummary: "Fixed the dark mode toggle."),
            PondDuck(id: "b", name: "Sage", lastActiveAt: ms(10), chatTitle: "Unrelated"),
        ]
        #expect(RoomRoster.visible(ducks, query: "marketplace", now: now).map(\.id) == ["a"])
        #expect(RoomRoster.visible(ducks, query: "dark mode", now: now).map(\.id) == ["a"])
        #expect(RoomRoster.visible(ducks, query: "pip", now: now).map(\.id) == ["a"])
        #expect(RoomRoster.visible(ducks, query: "sage", now: now).map(\.id) == ["b"])
    }

    @Test func atListShowsAClosedDuckByNameAndInsertsItsName() {
        let off = RoomThread(sessionId: "s1", title: "Zoom Marketplace review fixes", state: .idle, name: "Kiwi", isOpen: false, lastActiveAt: ms(3 * 86_400 + 60))
        var withSummary = off
        withSummary.lastSummary = "Fixed the review comments."
        let on = RoomThread(sessionId: "s2", title: "Other", state: .idle, name: "Sage")
        let c = RoomMention.candidates(query: "kiw", threads: [withSummary, on], people: [], now: now)
        #expect(c.count == 1)
        #expect(c[0].addressee.label == "Kiwi")
        #expect(c[0].subtitle == "Closed 3d ago \u{00B7} Fixed the review comments.")
        #expect(c[0].insertion == "@Kiwi ")
        #expect(RoomMention.candidates(query: "zoom", threads: [withSummary], people: [], now: now).isEmpty)
    }

}
