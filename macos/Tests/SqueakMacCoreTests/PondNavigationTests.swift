import Testing
@testable import SqueakMacCore

/// The route model: one remembered page per pond, one event function, one way back. Every reader (pill, body, Esc, bar) takes
/// the page from `PondNavigation.page(of:)`, so these are the rules the screen follows.
@Suite struct PondNavigationTests {
    let notebook = TabItem(.notebook, "n1")

    /// The shown pond's page is its own: A on the Room, B untouched, then B is open: the body and the pill say Dashboard.
    @Test func switchingPondShowsTheOpenPondsPageNotTheLastOnes() {
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        #expect(nav.page(of: "A") == .room)
        #expect(nav.page(of: "B") == .dashboard)
        #expect(nav.centre(pond: "B").switchSelection == .dashboard)
        #expect(nav.centre(pond: "B").stripPage == .dashboard)
        #expect(nav.centre(pond: "A").stripPage == .room)
    }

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

    @Test func escapeFromAnItemKeepsThePageAndLeavesTheItem() {
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        let live = nav.centre(pond: "A", item: notebook)
        let step = nav.send(.escape, pond: "A", live: live)
        #expect(step.effects.deselectItem); #expect(step.effects.page == nil)
        #expect(nav.page(of: "A") == .room)
    }

    @Test func aSwipeThatLandsStoresThePageOnlyWhileAPageShows() {
        var nav = PondNavigation()
        var step = nav.send(.swipe(to: .room), pond: "A", live: nav.centre(pond: "A"))
        #expect(step.effects.page == .room); #expect(nav.page(of: "A") == .room)
        // An item covers the pages: the swipe is ignored and nothing is stored.
        step = nav.send(.swipe(to: .dashboard), pond: "A", live: nav.centre(pond: "A", item: notebook))
        #expect(step.effects.isEmpty); #expect(nav.page(of: "A") == .room)
    }

    /// The live centre can never overrule the remembered page: a stale page in `live` is replaced.
    @Test func aStaleLivePageNeverWins() {
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        let stale = PondCentre(page: .dashboard)
        let step = nav.send(.swipe(to: .room), pond: "A", live: stale)
        #expect(step.effects.isEmpty); #expect(nav.page(of: "A") == .room)
    }

    @Test func openAnItemFromTheRoomThenCloseItShowsTheRoomUnderneath() {
        var nav = PondNavigation()
        var store = TabStore()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        store.openPondItem(notebook, in: "A")
        #expect(nav.centre(pond: "A", item: store.currentPondItem("A")).shows == .item(notebook))
        store.closePondItem(notebook, in: "A")
        // Nothing else to land on: the remembered page shows, not a Duck.
        #expect(nav.centre(pond: "A", item: store.currentPondItem("A")).shows == .page(.room))
    }

    @Test func switchFromAnItemDeselectsItAndStoresThePage() {
        var nav = PondNavigation()
        let step = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A", item: notebook))
        #expect(step.effects.deselectItem); #expect(!step.opensPond)
        #expect(nav.page(of: "A") == .room)
    }

    // MARK: The route as the app wires it: pages from `PondNavigation`, the open item read from the tab store the Navigator fronts.

    @Test func openItemThenSwitchPondAndBackRestoresTheItem() {
        var nav = PondNavigation()
        var store = TabStore()
        store.openPondItem(notebook, in: "A")
        _ = nav.send(.switchTo(.room), pond: "B", live: nav.centre(pond: "B", item: store.currentPondItem("B")))
        #expect(nav.centre(pond: "B", item: store.currentPondItem("B")).shows == .page(.room))
        let back = nav.centre(pond: "A", item: store.currentPondItem("A"))
        #expect(back.shows == .item(notebook))
        #expect(back.page == .dashboard)
    }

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
