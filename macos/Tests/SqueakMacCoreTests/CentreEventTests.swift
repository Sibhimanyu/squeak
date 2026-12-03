import Testing
@testable import SqueakMacCore

/// The Centre store's event function: `PondCentre.step` computes the next state and what the store carries out.
@Suite struct CentreEventTests {
    let notebook = TabItem(.notebook, "n1")

    @Test func switchFromTheNewDuckPageLeavesItAndOpensThePond() {
        let s = PondCentre(page: .dashboard, newDuck: true).step(.switchTo(.room))
        #expect(s.next.shows == .page(.room))
        #expect(s.effects.page == .room); #expect(s.effects.closeNewDuck); #expect(s.opensPond); #expect(!s.keepsOrigin)
    }

    @Test func switchFromADuckLeavesItEvenOnTheSamePage() {
        let s = PondCentre(page: .room, duck: "dhol").step(.switchTo(.room))
        #expect(s.next.shows == .page(.room))
        #expect(s.effects.page == nil); #expect(s.effects.leaveDuck); #expect(s.opensPond)
    }

    @Test func switchOnAPageOnlyWritesThePage() {
        let s = PondCentre(page: .dashboard).step(.switchTo(.room))
        #expect(s.effects.page == .room); #expect(!s.opensPond); #expect(!s.effects.leaveDuck)
    }

    @Test func switchFromAnItemDeselectsIt() {
        let s = PondCentre(page: .dashboard, item: notebook).step(.switchTo(.room))
        #expect(s.effects.deselectItem); #expect(s.next.shows == .page(.room))
    }

    @Test func swipeMovesThePageOnlyWhileAPageShows() {
        let page = PondCentre(page: .dashboard).step(.swipe(to: .room))
        #expect(page.effects.page == .room); #expect(!page.opensPond)
        let duck = PondCentre(page: .dashboard, duck: "d").step(.swipe(to: .room))
        #expect(duck.effects.isEmpty); #expect(duck.next.page == .dashboard)
        let newDuck = PondCentre(page: .dashboard, newDuck: true).step(.swipe(to: .room))
        #expect(newDuck.effects.isEmpty)
    }

    @Test func escapeChainItemDuckRoomDashboard() {
        var c = PondCentre(page: .room, duck: "d", item: notebook)
        var s = c.step(.escape); #expect(s.effects.deselectItem); c = s.next
        #expect(c.shows == .duck("d"))
        s = c.step(.escape); #expect(s.next.shows == .page(.room)); #expect(s.effects.leaveDuck); #expect(s.opensPond); c = s.next
        s = c.step(.escape); #expect(s.next.shows == .page(.dashboard)); #expect(s.effects.page == .dashboard); c = s.next
        s = c.step(.escape); #expect(s.effects.isEmpty); #expect(!s.opensPond)
    }

    @Test func escapeOnTheNewDuckPageClosesItWithoutTouchingThePage() {
        let s = PondCentre(page: .room, newDuck: true).step(.escape)
        #expect(s.effects.closeNewDuck); #expect(s.effects.page == nil); #expect(s.opensPond)
    }

    @Test func deepLinkOpensTheDuckOverTheRememberedPage() {
        let s = PondCentre(page: .room).step(.deepLink(duck: "dhol"))
        #expect(s.next.shows == .duck("dhol")); #expect(s.next.page == .room)
        #expect(s.effects.openDuck == "dhol"); #expect(s.effects.page == nil); #expect(!s.opensPond)
        // Already open: nothing to open.
        #expect(PondCentre(page: .room, duck: "dhol").step(.deepLink(duck: "dhol")).effects.isEmpty)
    }

    @Test func startNewDuckThenSwitchAway() {
        let a = PondCentre(page: .room, duck: "d").step(.startNewDuck)
        #expect(a.effects.openNewDuck); #expect(a.next.shows == .newDuck)
        let b = a.next.step(.switchTo(.dashboard))
        #expect(b.effects.closeNewDuck); #expect(b.opensPond); #expect(b.next.shows == .page(.dashboard))
    }

    @Test func tabClosedGoesBackToThePageAndOpensThePond() {
        let s = PondCentre(page: .dashboard, duck: "d").step(.tabClosed(backTo: .room))
        #expect(s.next.shows == .page(.room)); #expect(s.opensPond); #expect(!s.keepsOrigin)
        // Even when the page was already the Room and no Duck is selected (a chat tab over a page): the Pond page opens.
        let again = PondCentre(page: .room).step(.tabClosed(backTo: .room))
        #expect(again.opensPond); #expect(again.effects.page == nil)
    }

    @Test func goBackKeepsTheOriginAndWorksForAnotherPondsRememberedCentre() {
        // The origin Pond is not the one on screen: its centre is only its remembered page.
        let s = PondCentre(page: .dashboard).step(.goBack(to: .room))
        #expect(s.effects.page == .room); #expect(s.opensPond); #expect(s.keepsOrigin)
        // Same page: still opens the Pond (the screen is on another Pond).
        let same = PondCentre(page: .room).step(.goBack(to: .room))
        #expect(same.effects.page == nil); #expect(same.opensPond); #expect(same.keepsOrigin)
    }

    @Test func selectItemAndSelectDuckEvents() {
        let item = PondCentre(page: .room).step(.selectItem(notebook))
        #expect(item.next.shows == .item(notebook)); #expect(!item.opensPond)
        let duckTab = PondCentre(page: .room).step(.selectItem(.duck("d")))
        #expect(duckTab.next.shows == .duck("d")); #expect(duckTab.effects.openDuck == "d")
        #expect(PondCentre(page: .room, newDuck: true).step(.selectDuck("d")).effects.closeNewDuck)
    }
}
