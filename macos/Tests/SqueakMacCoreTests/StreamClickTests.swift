import Foundation
import Testing
@testable import SqueakMacCore

/// A Stream's Ducks from the daemon's `duckList`: open ones in the daemon's order, then the Closed fold in its order; the count,
/// the avatars and the page's list all read the same list, and every click on a Stream goes to its page (`StreamRouting`).
@Suite struct StreamClickTests {
    private func wire(_ id: String, _ state: StreamDuckWire.State = .open) -> StreamDuckWire { StreamDuckWire(id: id, name: id.uppercased(), state: state) }

    @Test func openDucksComeFirstThenTheClosedFoldInTheDaemonsOrder() {
        let list = [wire("a", .working), wire("b"), wire("z", .closed), wire("y", .closed)]
        let s = StreamDucks.sections(stream: PondStream(id: "w", ducks: list.map(\.id), duckList: list), sessions: [])
        #expect(s.open.map(\.id) == ["a", "b"] && s.closed.map(\.id) == ["z", "y"] && s.closedTitle == "Closed \u{00B7} 2")
        let plan = StreamPagePlan(PondStream(id: "w", ducks: list.map(\.id), duckList: list))
        #expect(plan.openDucks.map(\.id) == ["a", "b"] && plan.closedDucks.map(\.id) == ["z", "y"] && plan.closedTitle == "Closed \u{00B7} 2")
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

    @Test func aClosedOnlyStreamDrawsNoAvatarsYetItsPageListsItsClosedDucks() {
        let stream = PondStream(id: "w", ducks: ["x"], duckList: [wire("x", .closed)])
        #expect(SidebarStreams.rows([stream])[0].avatars.isEmpty)
        let plan = StreamPagePlan(stream)
        #expect(plan.openDucks.isEmpty && plan.ducksCount == "none open" && plan.closedDucks.map(\.id) == ["x"])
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
