import Foundation
import Testing
@testable import SqueakMacCore

/// 2.50.1 live bugs on the New duck page (Pond with a tint): the wash was missing, and the strip's tabs did nothing.
/// Root causes: the window gated the wash on "a chat or the Room is open" (a list that never named the New duck page), and an item
/// tab selected from the New duck page changed the tab store but not the screen, which stayed on the page that hides every item.
@Suite struct NewDuckPageRootTests {
    private let a = "pond-a"
    private func newDuckScreen() -> Screen {
        Screen.resolve(ScreenInputs(base: .compose(.newThread, pond: a, workspace: nil), focusPond: a,
                                    facts: ScreenInputs.PondFacts(hasWorkspace: true, hasDuckRow: true)))
    }

    /// One table: every page kind a Pond's centre can show has the column wash; only pages outside a Pond do not.
    @Test func everyPageKindHasTheColumnWash() {
        for shows: Screen.Shows in [.pondPage(.dashboard), .pondPage(.room), .item(.notebook), .newDuck, .chat] {
            #expect(PondWash.columnWash(for: shows), "\(shows) lost the column wash")
        }
        #expect(!PondWash.columnWash(for: .other))
    }

    @Test func theNewDuckScreenNamesItsPondForTheWash() {
        let s = newDuckScreen()
        #expect(s.shows == .newDuck)
        #expect(s.columnWashPond == a)
        #expect(Screen.dashboard.columnWashPond == nil)
    }

    @Test func selectingAStripTabFromTheNewDuckPageLeavesIt() {
        let centre = PondCentre(page: .room, newDuck: true)
        let step = centre.step(.selectItem(.notebook))
        #expect(step.opensPond && step.effects.closeNewDuck)
        #expect(step.next.shows == .item(.notebook))
    }

    @Test func selectingDashboardOrRoomFromTheNewDuckPageLeavesIt() {
        for page in [PondPage.dashboard, .room] {
            let step = PondCentre(page: .room, newDuck: true).step(.switchTo(page))
            #expect(step.opensPond && step.next.shows == .page(page))
        }
    }

    @Test func aStageOpenedFromTheNewDuckPageLeavesIt() {
        let step = PondCentre(page: .dashboard, newDuck: true).step(.showStage)
        #expect(step.opensPond && !step.next.newDuck)
        #expect(PondCentre(page: .room, item: .notebook).step(.showStage).effects.isEmpty)
    }

    private func source(_ name: String) throws -> String {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        return try String(contentsOf: root.appendingPathComponent("Sources/SqueakMac/\(name)"), encoding: .utf8)
    }

    /// The window keeps no page list of its own, every pin and Stage entry goes through the core event, and the bar sits above the page.
    @Test func theViewsReadTheCoreDecisions() throws {
        let win = try source("ConversationWindow.swift")
        #expect(win.contains("model.screen.columnWashPond") && !win.contains("paneOpen ? model.screen.washPond"))
        #expect(try source("Ponds/Navigator.swift").contains("send(.selectItem(item), pond: pond)"))
        #expect(try source("Stage/AppModel+Stage.swift").contains(".send(.showStage"))
        #expect(try source("WorkbenchCentre.swift").contains(".zIndex(1)"))
    }
}
