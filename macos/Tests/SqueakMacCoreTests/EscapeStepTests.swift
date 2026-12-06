import Testing

@testable import SqueakMacCore

@Suite struct EscapeStepTests {
    private func step(
        overlay: Bool = false, page: EscapeRule.Page, running: Bool = false, stage: EscapeRule.Stage = .closed, fullScreen: Bool = false
    ) -> EscapeStep {
        EscapeRule.step(overlayOpen: overlay, page: page, turnRunning: running, stage: stage, fullScreen: fullScreen)
    }

    @Test func overlaysComeFirst() {
        #expect(step(overlay: true, page: .duckChat) == .nothing)
        // An overlay owns the key: not even full screen is left under it.
        #expect(step(overlay: true, page: .other, fullScreen: true) == .nothing)
    }

    @Test func stepsBackDuckThenRoomThenStops() {
        #expect(step(page: .duckChat) == .toRoom)
        #expect(step(page: .room) == .toDashboard)
        #expect(step(page: .dashboard) == .nothing)
        #expect(step(page: .other) == .nothing)
    }

    @Test func aPinnedItemGoesBackToThePageUnderneath() {
        #expect(step(page: .item) == .leaveItem)
        #expect(step(page: .item, stage: .open) == .closeStage)
    }

    @Test func aRunningTurnDoesNotChangeIt() {
        #expect(step(page: .duckChat, running: true) == .toRoom)
    }

    /// Every layer, from the top down, with the window full screen and not: the table of what Esc does.
    @Test func theRoutingTable() {
        let table: [(EscapeRule.Page, EscapeRule.Stage, EscapeStep)] = [
            (.room, .drawerOpen, .closeStageDrawer),
            (.item, .drawerOpen, .closeStageDrawer),
            (.room, .open, .closeStage),
            (.dashboard, .open, .closeStage),
            (.roomZoomed, .closed, .unzoom),
            (.duckChat, .closed, .toRoom),
            (.room, .closed, .toDashboard),
            (.item, .closed, .leaveItem),
        ]
        for (page, stage, want) in table {
            // Something to close: the same step whether or not the window is full screen, and never a full-screen exit.
            #expect(step(page: page, stage: stage) == want)
            #expect(step(page: page, stage: stage, fullScreen: true) == want)
        }
    }

    @Test func nothingToCloseLeavesFullScreenOnly() {
        for page in [EscapeRule.Page.dashboard, .other] {
            #expect(step(page: page, fullScreen: true) == .leaveFullScreen)
            #expect(step(page: page, fullScreen: false) == .nothing)
        }
    }
}
