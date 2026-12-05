import Testing
@testable import SqueakMacCore

@Suite struct PondCentreTests {
    let notebook = TabItem(.notebook, "n1")
    let artifact = TabItem.artifact(pond: "p", path: "/p/canvas.html")

    @Test func roomWhileItemSelectedThenDashboardThenEscThenSwipe() {
        var c = PondCentre(page: .dashboard, item: notebook)
        #expect(c.shows == .item(notebook)); #expect(c.switchSelection == nil)

        c.switchTo(.room)
        #expect(c.shows == .page(.room)); #expect(c.switchSelection == .room); #expect(c.stripPage == .room)

        c.switchTo(.dashboard)
        #expect(c.shows == .page(.dashboard)); #expect(c.stripPage == .dashboard)

        c.switchTo(.room)
        c.escape()   // Room: Esc goes to the Dashboard
        #expect(c.shows == .page(.dashboard)); #expect(c.stripPage == .dashboard)

        c.swipe(to: .room)
        #expect(c.shows == .page(.room)); #expect(c.switchSelection == .room)
    }

    @Test func switchFromAnItemWithRoomSelectedDrawsTheRoomNotAStaleDashboard() {
        // The live bug: the pref said Room, the strip had rested on Dashboard while unmounted.
        var c = PondCentre(page: .dashboard, item: notebook)
        c.switchTo(.room)
        #expect(c.stripPage == .room)
        #expect(c.switchSelection == .room)
    }

    @Test func escapeStepsBackOneLayerAtATime() {
        var c = PondCentre(page: .room, item: notebook)
        #expect(c.escapeStep == .deselectItem)
        c.escape(); #expect(c.shows == .page(.room))
        c.escape(); #expect(c.shows == .page(.dashboard))
        c.escape(); #expect(c.shows == .page(.dashboard)); #expect(c.escapeStep == .nothing)
    }

    @Test func swipeIsIgnoredWhileAnItemCoversThePages() {
        var c = PondCentre(page: .dashboard, item: notebook)
        c.swipe(to: .room); #expect(c.page == .dashboard)
    }

    @Test func anItemOverThePageKeepsThePageUnderneath() {
        var c = PondCentre(page: .room)
        c.selectItem(notebook)
        #expect(c.shows == .item(notebook)); #expect(c.selectedTab == notebook)
        c.escape()
        #expect(c.shows == .page(.room)); #expect(c.page == .room)
        // An artifact opened over the Room shows over it, and selecting another item swaps them.
        c.selectItem(artifact); #expect(c.shows == .item(artifact))
        c.selectItem(notebook); #expect(c.shows == .item(notebook))
    }

    @Test func theSwipeCommitIsOneEventThatOnlySetsThePage() {
        let old = PondCentre(page: .dashboard)
        var next = old
        next.swipe(to: .room)
        #expect(next.effects(from: old) == PondCentre.Effects(page: .room))
    }

    @Test func theSwitchFromAnItemGoesToThePageAndDeselectsIt() {
        let old = PondCentre(page: .dashboard, item: notebook)
        var next = old
        next.switchTo(.room)
        #expect(next.effects(from: old) == PondCentre.Effects(page: .room, deselectItem: true))
    }

    @Test func newDuckPageIsItsOwnStateAndNeverTheLastItem() {
        var c = PondCentre(page: .room, item: notebook)
        c.startNewDuck()
        #expect(c.shows == .newDuck)
        #expect(c.selectedTab == nil)
        #expect(c.switchSelection == nil)
        #expect(c.page == .room)
        // Built from live state where an item is still selected: it does not leak in.
        let live = PondCentre(page: .room, item: notebook, newDuck: true)
        #expect(live.shows == .newDuck); #expect(live.selectedTab == nil)
    }

    @Test func newDuckPageLeavesOnTheSwitchAnItemAndEsc() {
        var c = PondCentre(page: .dashboard, newDuck: true)
        #expect(c.escapeStep == .closeNewDuck)
        c.escape(); #expect(c.shows == .page(.dashboard))

        c = PondCentre(page: .room, newDuck: true); c.switchTo(.dashboard)
        #expect(c.shows == .page(.dashboard)); #expect(c.switchSelection == .dashboard)

        c = PondCentre(page: .room, newDuck: true); c.selectItem(notebook)
        #expect(c.shows == .item(notebook))
        // A swipe does not move the strip while the New duck page covers it.
        c = PondCentre(page: .room, newDuck: true); c.swipe(to: .dashboard)
        #expect(c.page == .room)
    }

    @Test func newDuckPageEffects() {
        let old = PondCentre(page: .room, item: notebook)
        var c = old; c.startNewDuck()
        #expect(c.effects(from: old).openNewDuck)
        var back = c; back.switchTo(.room)
        #expect(back.effects(from: c).closeNewDuck)
    }
}
