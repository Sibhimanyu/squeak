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

    @Test func openChatSelectsItsDuckBySession() {
        let m = DuckAvatarRow.build(roster: roster(), place: .chat(sessionId: "s-bo", duckId: nil))
        #expect(m.selectedDuck == "bo" && m.ducks.map(\.id) == ["ada", "bo", "di"])
    }

    // MARK: Pond rows and the Pond panel
}
