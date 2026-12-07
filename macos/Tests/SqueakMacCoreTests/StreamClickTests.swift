import Foundation
import Testing
@testable import SqueakMacCore

/// What a Stream click yields from the daemon's `duckList`: the one open Duck opens, anything else lists open Ducks then the
/// folded Closed section, none offers only "New Duck", and a Pond with no Git opens its Room. The count, the avatars and the
/// click all read the same list.
@Suite struct StreamClickTests {
    private func wire(_ id: String, _ state: StreamDuckWire.State = .open) -> StreamDuckWire { StreamDuckWire(id: id, name: id.uppercased(), state: state) }
    private func choice(_ list: [StreamDuckWire], plain: Bool = false) -> StreamDuckChoice {
        let stream = PondStream(id: "w", ducks: list.map(\.id), duckList: list)
        return StreamDuckChoice.decide(StreamDucks.sections(stream: stream, sessions: []), isPlainFolder: plain)
    }

    @Test func noDucksOffersOnlyANewDuck() { #expect(choice([]) == .newDuck) }

    @Test func oneOpenDuckAndNoClosedOpensItDirectly() {
        guard case .open(let duck) = choice([wire("a", .working)]) else { Issue.record("expected .open"); return }
        #expect(duck.id == "a")
    }

    @Test func twoOpenDucksListThemWithNoClosedSection() {
        guard case .popout(let s) = choice([wire("a"), wire("b")]) else { Issue.record("expected .popout"); return }
        #expect(s.open.map(\.id) == ["a", "b"] && s.closed.isEmpty)
    }

    @Test func anyClosedDuckMeansTheListNeverAnImmediateOpen() {
        guard case .popout(let s) = choice([wire("a"), wire("z", .closed)]) else { Issue.record("expected .popout"); return }
        #expect(s.open.map(\.id) == ["a"] && s.closed.map(\.id) == ["z"] && s.closedTitle == "Closed \u{00B7} 1")
        // Only closed Ducks: still a list (the fold, then New Duck), never an empty "New Duck only" popout.
        guard case .popout(let onlyClosed) = choice([wire("y", .closed), wire("z", .closed)]) else { Issue.record("expected .popout"); return }
        #expect(onlyClosed.open.isEmpty && onlyClosed.closedTitle == "Closed \u{00B7} 2")
    }

    @Test func aPondWithNoGitOpensItsRoomWhateverTheDucks() {
        #expect(choice([], plain: true) == .room)
        #expect(choice([wire("a"), wire("b")], plain: true) == .room)
    }

    @Test func theCountTheAvatarsAndTheClickListAreTheSameOpenDucks() throws {
        // 99 open Ducks and 4 closed: the case that drew "3 avatars +96" and then listed nothing.
        let open = (0..<99).map { wire("o\($0)", $0 == 0 ? .working : .open) }
        let closed = (0..<4).map { wire("c\($0)", .closed) }
        let stream = PondStream(id: "w", name: "Big", ducks: (open + closed).map(\.id), duckList: open + closed)
        let row = try #require(SidebarStreams.rows([stream]).first)
        let rail = try #require(PondStreamsRail.rows([stream]).first)
        let sections = StreamDucks.sections(stream: stream, sessions: [])
        #expect(stream.openDucks == 99 && stream.closedDucks == 4)
        #expect(row.avatars.count == 99 && row.shownAvatars.count == 3 && row.moreAvatars == 96)
        #expect(rail.avatars.count == 3 && rail.moreAvatars == 96)
        #expect(row.avatars.map(\.id) == sections.open.map(\.id))
        #expect(sections.open.count == stream.openDucks && sections.closed.count == stream.closedDucks)
    }

    @Test func aClosedOnlyStreamDrawsNoAvatarsYetClicksIntoItsClosedDucks() throws {
        let stream = PondStream(id: "w", ducks: ["x"], duckList: [wire("x", .closed)])
        #expect(SidebarStreams.rows([stream])[0].avatars.isEmpty)
        guard case .popout(let s) = StreamDuckChoice.decide(StreamDucks.sections(stream: stream, sessions: []), isPlainFolder: false) else { Issue.record("expected .popout"); return }
        #expect(s.closed.map(\.id) == ["x"])
    }

    // The sidebar row and the Dashboard Streams card both call `StreamRouting.destination` with the Stream's pond and id, so one
    // Stream resolves to one destination wherever it is clicked (the source scan in PondDashboardFeedTests pins both call sites).
    @Test func aSidebarRowClickAndADashboardRowClickResolveToTheSameStreamPage() {
        let sidebarRow = SidebarStreams.rows([PondStream(id: "w1", name: "Search", duckList: [wire("a")])])[0]
        let dashboardRow = PondStreamsRail.rows([PondStream(id: "w1", name: "Search", duckList: [wire("a")])])[0]
        let fromSidebar = StreamRouting.destination(pondId: "p", streamId: sidebarRow.id, isPlainFolder: false)
        let fromDashboard = StreamRouting.destination(pondId: "p", streamId: dashboardRow.id, isPlainFolder: false)
        #expect(fromSidebar == .streamPage(pondId: "p", streamId: "w1"))
        #expect(fromSidebar == fromDashboard)
        #expect(StreamRouting.destination(pondId: "p", streamId: "main", isPlainFolder: true) == .room)
    }
}
