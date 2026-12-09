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

    @Test func aRunningTurnDoesNotChangeIt() {
        #expect(step(page: .duckChat, running: true) == .toRoom)
    }

}
