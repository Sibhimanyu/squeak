import Testing

@testable import SqueakMacCore

@Suite struct EscapeStepTests {
    private func step(new: Bool = true, overlay: Bool = false, page: EscapeRule.Page, running: Bool = false) -> EscapeStep {
        EscapeRule.step(isNewLayout: new, overlayOpen: overlay, page: page, turnRunning: running)
    }

    @Test func overlaysComeFirst() {
        #expect(step(overlay: true, page: .duckChat) == .nothing)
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

    @Test func classicLayoutOnlySwallows() {
        #expect(step(new: false, page: .duckChat) == .nothing)
        #expect(step(new: false, page: .room) == .nothing)
    }
}
