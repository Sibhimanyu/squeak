import Testing
@testable import SqueakMacCore

/// The Centre store's event function: `PondCentre.step` computes the next state and what the store carries out.
@Suite struct CentreEventTests {
    let notebook = TabItem(.notebook, "n1")
    let artifact = TabItem.artifact(pond: "p", path: "/p/canvas.html")

    @Test func switchFromTheNewDuckPageLeavesItAndOpensThePond() {
        let s = PondCentre(page: .dashboard, newDuck: true).step(.switchTo(.room))
        #expect(s.next.shows == .page(.room))
        #expect(s.effects.page == .room); #expect(s.effects.closeNewDuck); #expect(s.opensPond)
    }

    @Test func switchOnAPageOnlyWritesThePage() {
        let s = PondCentre(page: .dashboard).step(.switchTo(.room))
        #expect(s.effects.page == .room); #expect(!s.opensPond)
    }

    @Test func switchFromAnItemDeselectsIt() {
        let s = PondCentre(page: .dashboard, item: notebook).step(.switchTo(.room))
        #expect(s.effects.deselectItem); #expect(s.next.shows == .page(.room))
    }

    @Test func swipeMovesThePageOnlyWhileAPageShows() {
        let page = PondCentre(page: .dashboard).step(.swipe(to: .room))
        #expect(page.effects.page == .room); #expect(!page.opensPond)
        let item = PondCentre(page: .dashboard, item: artifact).step(.swipe(to: .room))
        #expect(item.effects.isEmpty); #expect(item.next.page == .dashboard)
        let newDuck = PondCentre(page: .dashboard, newDuck: true).step(.swipe(to: .room))
        #expect(newDuck.effects.isEmpty)
    }

    @Test func escapeChainItemRoomDashboard() {
        var c = PondCentre(page: .room, item: notebook)
        var s = c.step(.escape); #expect(s.effects.deselectItem); #expect(!s.opensPond); c = s.next
        #expect(c.shows == .page(.room))
        s = c.step(.escape); #expect(s.next.shows == .page(.dashboard)); #expect(s.effects.page == .dashboard); c = s.next
        s = c.step(.escape); #expect(s.effects.isEmpty); #expect(!s.opensPond)
    }

    @Test func escapeOnTheNewDuckPageClosesItWithoutTouchingThePage() {
        let s = PondCentre(page: .room, newDuck: true).step(.escape)
        #expect(s.effects.closeNewDuck); #expect(s.effects.page == nil); #expect(s.opensPond)
    }

    @Test func startNewDuckThenSwitchAway() {
        let a = PondCentre(page: .room, item: notebook).step(.startNewDuck)
        #expect(a.effects.openNewDuck); #expect(a.next.shows == .newDuck)
        let b = a.next.step(.switchTo(.dashboard))
        #expect(b.effects.closeNewDuck); #expect(b.opensPond); #expect(b.next.shows == .page(.dashboard))
    }

    @Test func selectItemShowsItOverTheRememberedPage() {
        let item = PondCentre(page: .room).step(.selectItem(notebook))
        #expect(item.next.shows == .item(notebook)); #expect(item.next.page == .room); #expect(!item.opensPond)
        #expect(PondCentre(page: .room, newDuck: true).step(.selectItem(notebook)).effects.closeNewDuck)
    }

    @Test func aDuckIsNeverACentreState() throws {
        // The centre knows pages, items and the New duck page only: no Duck to select, link to or leave.
        let c = PondCentre(page: .room, item: artifact)
        #expect(c.selectedTab == artifact)
        #expect(PondCentre(page: .room).selectedTab == nil)
        #expect(PondCentre(page: .room, newDuck: true).selectedTab == nil)
    }
}
