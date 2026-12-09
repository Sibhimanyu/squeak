import Testing
@testable import SqueakMacCore

/// The route model: one remembered page per pond, one event function, one way back. Every reader (pill, body, Esc, bar) takes
/// the page from `PondNavigation.page(of:)`, so these are the rules the screen follows.
@Suite struct PondNavigationTests {
    let notebook = TabItem(.notebook, "n1")

    @Test func eachPondRemembersItsOwnPage() {
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        _ = nav.send(.switchTo(.room), pond: "B", live: nav.centre(pond: "B"))
        _ = nav.send(.switchTo(.dashboard), pond: "B", live: nav.centre(pond: "B"))
        #expect(nav.page(of: "A") == .room)
        #expect(nav.page(of: "B") == .dashboard)
        #expect(nav.page(of: "C") == .dashboard)
    }

    @Test func escapeStepsRoomToDashboardAndStops() {
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        var step = nav.send(.escape, pond: "A", live: nav.centre(pond: "A"))
        #expect(step.effects.page == .dashboard); #expect(nav.page(of: "A") == .dashboard)
        step = nav.send(.escape, pond: "A", live: nav.centre(pond: "A"))
        #expect(step.effects.isEmpty); #expect(nav.page(of: "A") == .dashboard)
    }

    /// The live centre can never overrule the remembered page: a stale page in `live` is replaced.
    @Test func aStaleLivePageNeverWins() {
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        let stale = PondCentre(page: .dashboard)
        let step = nav.send(.swipe(to: .room), pond: "A", live: stale)
        #expect(step.effects.isEmpty); #expect(nav.page(of: "A") == .room)
    }

    // MARK: The route as the app wires it: pages from `PondNavigation`, the open item read from the tab store the Navigator fronts.

    @Test func closingTheCurrentTabPicksTheNeighbourAndEscKeepsTheRest() {
        var nav = PondNavigation()
        var store = TabStore()
        let a = TabItem.file("a.md"), b = TabItem.file("b.md")
        store.openPondItem(a, in: "A"); store.openPondItem(b, in: "A")
        let closed = store.closeCurrentPondItem(in: "A")
        #expect(closed)
        #expect(nav.centre(pond: "A", item: store.currentPondItem("A")).shows == .item(a))
        let live = nav.centre(pond: "A", item: store.currentPondItem("A"))
        let step = nav.send(.escape, pond: "A", live: live)
        #expect(step.effects.deselectItem)
        store.deselectPondItem(in: "A")
        #expect(store.pondItems("A") == [a])
        #expect(nav.centre(pond: "A", item: store.currentPondItem("A")).shows == .page(.dashboard))
    }
}
