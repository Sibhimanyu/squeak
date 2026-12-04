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
        // A Duck covers the pages: the swipe is ignored and nothing is stored.
        step = nav.send(.swipe(to: .dashboard), pond: "A", live: nav.centre(pond: "A", duck: "dhol"))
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

    @Test func openAnItemFromTheRoomThenCloseItComesBackToTheRoom() {
        var nav = PondNavigation()
        var origins = PondOriginStack()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        origins.opened(tab: "t1", pond: "A", page: nav.page(of: "A"))
        // The person wanders to the Dashboard, then closes the tab: back to where it was opened from.
        _ = nav.send(.switchTo(.dashboard), pond: "A", live: nav.centre(pond: "A", item: notebook))
        let back = origins.closed(tab: "t1")
        #expect(back == PondOriginStack.Origin(pond: "A", page: .room))
        let step = nav.send(.goBack(to: back!.page), pond: back!.pond, live: nav.centre(pond: "A"))
        #expect(step.opensPond); #expect(step.keepsOrigin)
        #expect(nav.page(of: "A") == .room)
    }

    @Test func openADuckFromTheRoomThenGoBackLandsOnTheRoomOfThatPond() {
        var nav = PondNavigation()
        var origins = PondOriginStack()
        _ = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A"))
        origins.opened(tab: "duck", pond: "A", page: .room)
        let open = nav.send(.deepLink(duck: "dhol"), pond: "A", live: nav.centre(pond: "A"))
        #expect(open.effects.openDuck == "dhol")
        // The page underneath stays the Room while the Duck covers it.
        #expect(nav.page(of: "A") == .room)
        // Another pond was opened meanwhile; the way back still names pond A.
        _ = nav.send(.switchTo(.dashboard), pond: "B", live: nav.centre(pond: "B"))
        let back = origins.closed(tab: "duck")
        #expect(back?.pond == "A")
        _ = nav.send(.goBack(to: back!.page), pond: back!.pond, live: nav.centre(pond: "A", duck: "dhol"))
        #expect(nav.page(of: "A") == .room); #expect(nav.page(of: "B") == .dashboard)
    }

    @Test func switchFromADuckLeavesItAndStoresThePage() {
        var nav = PondNavigation()
        let step = nav.send(.switchTo(.room), pond: "A", live: nav.centre(pond: "A", duck: "dhol"))
        #expect(step.effects.leaveDuck); #expect(step.opensPond)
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

    @Test func openDuckThenEscGoesToTheRoomAndWayBackCrossesPonds() {
        var nav = PondNavigation()
        var origins = PondOriginStack()
        _ = nav.send(.deepLink(duck: "d1"), pond: "A", live: nav.centre(pond: "A"))
        let open = nav.centre(pond: "A", duck: "d1")
        let step = nav.send(.escape, pond: "A", live: open)
        #expect(step.effects.page == .room)
        #expect(nav.page(of: "A") == .room)
        origins.opened(tab: "t1", pond: "A", page: .room)
        let origin = origins.closed(tab: "t1")
        #expect(origin?.pond == "A" && origin?.page == .room)
        _ = nav.send(.goBack(to: .dashboard), pond: "A", live: nav.centre(pond: "A"))
        #expect(nav.page(of: "A") == .dashboard)
        #expect(nav.page(of: "B") == .dashboard)
    }
}
