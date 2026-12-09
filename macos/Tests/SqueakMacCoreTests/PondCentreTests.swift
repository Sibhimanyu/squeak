import Testing
@testable import SqueakMacCore

@Suite struct PondCentreTests {
    let notebook = TabItem(.notebook, "n1")
    let artifact = TabItem.artifact(pond: "p", path: "/p/canvas.html")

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

    @Test func theSwitchFromAnItemGoesToThePageAndDeselectsIt() {
        let old = PondCentre(page: .dashboard, item: notebook)
        var next = old
        next.switchTo(.room)
        #expect(next.effects(from: old) == PondCentre.Effects(page: .room, deselectItem: true))
    }

}
