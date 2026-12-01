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

    @Test func closedRowLeadsWithTheTitleAndSaysWhenItWentOff() {
        let off = PondDuck(id: "a", name: "Pip", isOpen: false, currentSessionId: "s", lastActiveAt: ms(3 * 86_400 + 60), chatTitle: "Zoom Marketplace review fixes", lastSummary: "Fixed the review comments.")
        let row = RoomRoster.row(off, now: now)
        #expect(row.heading == "Pip" && row.chatTitle == "Zoom Marketplace review fixes")
        #expect(row.presenceLine == "Closed 3d ago" && row.lastSummary == "Fixed the review comments.")
        // No name sent and no title: "Untitled chat".
        #expect(RoomRoster.row(PondDuck(id: "b", name: "Pip", isOpen: false, wearsName: false), now: now).heading == "Untitled chat")
        // Open keeps its name.
        #expect(RoomRoster.row(PondDuck(id: "c", name: "Pip", chatTitle: "Whatever"), now: now).heading == "Pip")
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

    @Test func atListFallsBackToTheChatTitleForANamelessClosedDuck() {
        let nameless = RoomThread(sessionId: "s3", title: "Zoom Marketplace review fixes", state: .idle, isOpen: false, lastActiveAt: ms(60))
        let c = RoomMention.candidates(query: "zoom", threads: [nameless], people: [], now: now)
        #expect(c.count == 1 && c[0].addressee.label == "Zoom Marketplace review fixes")
        #expect(c[0].insertion == "@Zoom Marketplace review fixes ")
    }

    @Test func dashboardClosedRowsCarryTheirNote() {
        let d = PondDuck(id: "a", name: "Pip", isOpen: false, currentSessionId: "s1", lastActiveAt: ms(7200), lastSummary: "Done.")
        let notes = PondClosedNote.notes([d, PondDuck(id: "b", name: "Sage", currentSessionId: "s2")], now: now)
        #expect(notes == ["s1": PondClosedNote(line: "Closed 2h ago", summary: "Done.")])
    }
}
