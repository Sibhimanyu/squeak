import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct NewLayoutTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func ms(_ ago: TimeInterval) -> Int64 { Int64((now.timeIntervalSince1970 - ago) * 1000) }

    func roster() -> DuckRoster {
        RoomRoster.roster([
            PondDuck(id: "ada", name: "Ada", colourSeed: "seed-ada", currentSessionId: "s-ada", state: .working, lastActiveAt: ms(10)),
            PondDuck(id: "bo", name: "Bo", currentSessionId: "s-bo", state: .waiting, lastActiveAt: ms(60)),
            PondDuck(id: "cy", name: "Cy", isOpen: false, currentSessionId: "s-cy", lastActiveAt: ms(5)),
            PondDuck(id: "di", name: "Di", lastActiveAt: ms(7200)),
        ], now: now)
    }

    // MARK: The Duck row

    @Test func roomPageSelectsRoomAndListsOpenDucksInRosterOrder() {
        let m = DuckAvatarRow.build(roster: roster(), place: .room)
        #expect(m.roomSelected && m.selectedDuck == nil)
        #expect(m.ducks.map(\.id) == ["ada", "bo", "di"])
        #expect(m.ducks.allSatisfy { $0.isOpen })
    }

    @Test func dashboardShowsTheSameRowWithNothingSelected() {
        let m = DuckAvatarRow.build(roster: roster(), place: .dashboard)
        #expect(m.selection == .none)
        #expect(m.ducks.map(\.id) == ["ada", "bo", "di"])
    }

    @Test func openChatSelectsItsDuckBySession() {
        let m = DuckAvatarRow.build(roster: roster(), place: .chat(sessionId: "s-bo", duckId: nil))
        #expect(m.selectedDuck == "bo" && m.ducks.map(\.id) == ["ada", "bo", "di"])
    }

    @Test func hostDuckIdWinsWhenTheChatMovedOn() {
        // The Duck moved to a new chat: the session id no longer matches, the duck id still does.
        let m = DuckAvatarRow.build(roster: roster(), place: .chat(sessionId: "s-new", duckId: "ada"))
        #expect(m.selectedDuck == "ada")
    }

    @Test func closedDuckOpenedAppearsLastWhileOpenWithoutClosingOrOpeningIt() {
        let r = roster()
        let m = DuckAvatarRow.build(roster: r, place: .chat(sessionId: "s-cy", duckId: nil))
        #expect(m.ducks.map(\.id) == ["ada", "bo", "di", "cy"])
        #expect(m.selectedDuck == "cy")
        #expect(m.ducks.last?.isOpen == false)
        // Leaving it (Room) drops it from the row; the roster itself is untouched.
        #expect(DuckAvatarRow.build(roster: r, place: .room).ducks.map(\.id) == ["ada", "bo", "di"])
        #expect(r.closed.map(\.id) == ["cy"])
    }

    @Test func unknownChatSelectsNothingAndAddsNothing() {
        let m = DuckAvatarRow.build(roster: roster(), place: .chat(sessionId: "elsewhere", duckId: nil))
        #expect(m.selection == .none && m.ducks.map(\.id) == ["ada", "bo", "di"])
    }

    @Test func glyphOnlyOnWorkingDucksAndTriangleOnlyOnWaiting() {
        let m = DuckAvatarRow.build(roster: roster(), place: .room)
        #expect(m.ducks.filter(\.showsWorkingGlyph).map(\.id) == ["ada"])
        #expect(m.ducks.filter(\.needsYou).map(\.id) == ["bo"])
        #expect(m.ducks.first { $0.id == "di" }?.opensChat == false)
        #expect(m.ducks.first { $0.id == "ada" }?.colourSeed == "seed-ada")
    }

    // MARK: Pond rows and the Pond panel

    @Test func pondRowMarks() {
        #expect(PondRowMarks.of(needsYou: 0, unread: 0) == PondRowMarks(needsYou: false, badge: nil))
        let m = PondRowMarks.of(needsYou: 2, unread: 3)
        #expect(m.needsYou && m.badge == 3 && m.badgeText == "3")
        #expect(PondRowMarks.of(needsYou: 0, unread: 140).badgeText == "99+")
        #expect(PondRowMarks.of(needsYou: 0, unread: 140).needsYou == false)
    }
}
