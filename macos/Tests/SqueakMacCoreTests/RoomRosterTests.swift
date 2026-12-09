import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RoomRosterTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func ms(_ ago: TimeInterval) -> Int64 { Int64((now.timeIntervalSince1970 - ago) * 1000) }

    @Test func groupsOpenNewestFirstThenClosed() {
        let ducks = [
            PondDuck(id: "a", name: "Ada", lastActiveAt: ms(7200), createdAt: 1),
            PondDuck(id: "b", name: "Bo", isOpen: false, lastActiveAt: ms(10)),
            PondDuck(id: "c", name: "Cy", lastActiveAt: ms(60)),
            PondDuck(id: "d", name: "Di", createdAt: ms(5)),
        ]
        let r = RoomRoster.roster(ducks, now: now)
        #expect(r.open.map(\.id) == ["d", "c", "a"])
        #expect(r.closed.map(\.id) == ["b"])
        #expect(r.count == 4)
        #expect(RoomRoster.header(4) == "Ducks \u{00B7} 4" && RoomRoster.closedLabel(1) == "Closed \u{00B7} 1")
    }

    @Test func aClosedDuckIsKnownByItsNameNotItsChatTitle() throws {
        let kiwi = PondDuck(id: "k", name: "Kiwi", isOpen: false, lastActiveAt: ms(10), chatTitle: "Fix the login bug")
        #expect(RoomRoster.row(kiwi, now: now).heading == "Kiwi")
        // The host's heading can be the chat title for a Closed Duck: the name still wins.
        let old = try PondRowJSON.duck(#"{"id":"k","name":"Kiwi","open":false,"chatTitle":"Fix the login bug","heading":"Fix the login bug"}"#)
        #expect(RoomRoster.row(old, now: now).heading == "Kiwi")
        // No name sent: the chat title stands in, else "Untitled chat".
        let bare = try PondRowJSON.duck(#"{"id":"n","open":false,"chatTitle":"Fix the login bug"}"#)
        #expect(RoomRoster.row(bare, now: now).heading == "Fix the login bug")
        let none = try PondRowJSON.duck(#"{"id":"m","open":false}"#)
        #expect(RoomRoster.row(none, now: now).heading == "Untitled chat")
    }

    @Test func defaultListIsAvailableOnlyAndSearchCoversEveryDuck() {
        let ducks = [
            PondDuck(id: "a", name: "Ada", role: "Layout builder", lastActiveAt: ms(7200)),
            PondDuck(id: "b", name: "Bo", role: "Tester", isOpen: false, lastActiveAt: ms(10), chatTitle: "Bo tester run"),
            PondDuck(id: "c", name: "Cy\u{00E9}", lastActiveAt: ms(60)),
            PondDuck(id: "d", name: "Old Dan", role: "layout reviewer", isOpen: false, lastActiveAt: 1),
        ]
        #expect(RoomRoster.visible(ducks, query: "", now: now).map(\.id) == ["c", "a"])
        #expect(RoomRoster.visible(ducks, query: "   ", now: now).map(\.id) == ["c", "a"])
        // by name (open) or chat title (closed, which wears no name), greyed (open false)
        let bo = RoomRoster.visible(ducks, query: "bo", now: now)
        #expect(bo.map(\.id) == ["b"] && bo[0].isOpen == false)
        // by role; Available first, then closed; case-insensitive
        #expect(RoomRoster.visible(ducks, query: "LAYOUT", now: now).map(\.id) == ["a", "d"])
        #expect(RoomRoster.visible(ducks, query: "layout rev", now: now).map(\.id) == ["d"])
        #expect(RoomRoster.visible(ducks, query: "cye", now: now).map(\.id) == ["c"])
        #expect(RoomRoster.visible(ducks, query: "zzz", now: now).isEmpty)
        #expect(RoomRoster.noMatchLine(" zzz ") == "No duck called \u{201C}zzz\u{201D}")
    }

    @Test func bringBackPutsTheDuckInTheDefaultList() {
        var ducks = [PondDuck(id: "a", name: "Ada"), PondDuck(id: "b", name: "Bo", isOpen: false)]
        #expect(RoomRoster.visible(ducks, query: "", now: now).map(\.id) == ["a"])
        ducks = RoomRoster.upserting(PondDuck(id: "b", name: "Bo", isOpen: true), into: ducks)
        #expect(Set(RoomRoster.visible(ducks, query: "", now: now).map(\.id)) == ["a", "b"])
        #expect(DuckAction.setOpen(duck: "b", open: true).request.path == "/native/ducks/b/state")
        #expect(RoomRoster.header(RoomRoster.roster(ducks, now: now).available.count) == "Ducks \u{00B7} 2")
    }

    @Test func decodesLeniently() throws {
        let json = #"{"id":"d1","name":"Ada","colourSeed":"seed","open":false,"state":"working","chatStatus":{"activity":"working","working":1,"needsYou":0},"extra":1}"#
        let d = try PondRowJSON.duck(json)
        #expect(d.colourSeed == "seed" && d.isOpen == false && d.state == .working && d.activity == .working && d.currentSessionId == nil)
        let bare = try PondRowJSON.duck(#"{"id":"x"}"#)
        #expect(bare.name == "Duck" && bare.colourSeed == "x" && bare.isOpen)
    }

    @Test func upsertsByDuckId() throws {
        var l = [PondDuck(id: "a", name: "A")]
        l = RoomRoster.upserting(PondDuck(id: "a", name: "A2"), into: l)
        l = RoomRoster.upserting(PondDuck(id: "b", name: "B"), into: l)
        #expect(l.map(\.name) == ["A2", "B"])
        #expect(RoomRoster.jobMessage(duckName: "Ada", text: " fix it ") == "@Ada fix it" && RoomRoster.jobMessage(duckName: "Ada", text: " ") == nil)
    }
}

@Suite struct SettingsPondsTests {
    private func pond(_ id: String, _ name: String, _ at: String?) -> PondDirectory.Pond {
        PondDirectory.Pond(id: id, name: name, lastActivityAt: at)
    }

    @Test func newestActivityFirstThenNone() {
        let l = SettingsPonds.ordered([
            pond("a", "Alpha", "2026-11-01T10:00:00Z"), pond("c", "Cedar", nil),
            pond("b", "Beta", "2026-11-05T10:00:00.500Z"), pond("d", "Birch", nil),
        ])
        #expect(l.map(\.id) == ["b", "a", "d", "c"])
    }

    @Test func selectionKeepsRequestedElseFirst() {
        let l = SettingsPonds.ordered([pond("a", "A", "2026-11-01T10:00:00Z"), pond("b", "B", "2026-11-05T10:00:00Z")])
        #expect(SettingsPonds.selection(requested: "a", in: l) == "a")
        #expect(SettingsPonds.selection(requested: "gone", in: l) == "b")
        #expect(SettingsPonds.selection(requested: nil, in: l) == "b")
        #expect(SettingsPonds.selection(requested: "a", in: []) == nil)
    }

}

@Suite struct RoomClosedGroupTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func closedGroupIsRecentFirstAndCapped() {
        let ducks = (0..<25).map { PondDuck(id: "d\($0)", name: "Duck \($0)", isOpen: false, lastActiveAt: Int64($0 + 1) * 1000) }
            + [PondDuck(id: "on", name: "On", lastActiveAt: 5)]
        let g = RoomRoster.closedGroup(ducks, now: now)
        #expect(g.rows.count == RoomRoster.closedCap)
        #expect(g.rows.first?.id == "d24")
        #expect(g.more == 5)
        #expect(g.rows.allSatisfy { !$0.isOpen })
    }

}

// Room v3: the profile popover for a person, the Mention text, and where a Duck's avatar or name leads.
@Suite("Room profile")
struct RoomProfileTests {
    private let members = [
        FlockMember(id: "m1", name: "Sibhi", role: .owner, online: true, you: true, email: "sibhi@x.com"),
        FlockMember(id: "m2", name: "Asha", role: .member, online: true, email: "asha@x.com"),
        FlockMember(id: "m3", name: "Dev", role: .viewer),
    ]

    private func task(_ id: String, _ state: RoomTaskState, duck: String?, at: Int64 = 0, proposed: Bool = false) -> RoomTask {
        RoomTask(id: id, messageId: "m" + id, state: state, proposed: proposed,
                 handedTo: duck.map { RoomTaskHandedTo(sessionId: $0, title: "t") }, updatedAt: at)
    }

    @Test func aDuckWithOpenWorkLeadsToItsCard() {
        let tasks = [task("t1", .working, duck: "s1", at: 1), task("t2", .blocked, duck: "s1", at: 5), task("t3", .working, duck: "s2", at: 9)]
        #expect(RoomProfile.duckClickTarget(sessionId: "s1", tasks: tasks) == .card("t2"), "the newest open Task")
        #expect(RoomProfile.duckClickTarget(sessionId: "s2", tasks: tasks) == .card("t3"))
    }

    @Test func aDuckWithoutOpenWorkLeadsToItsChat() {
        let tasks = [task("t1", .done, duck: "s1"), task("t2", .dropped, duck: "s1"), task("t3", .waiting, duck: "s1", proposed: true), task("t4", .working, duck: nil)]
        #expect(RoomProfile.duckClickTarget(sessionId: "s1", tasks: tasks) == .chat("s1"))
        #expect(RoomProfile.duckClickTarget(sessionId: "s9", tasks: []) == .chat("s9"))
    }
}
