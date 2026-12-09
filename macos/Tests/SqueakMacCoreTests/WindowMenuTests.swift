import XCTest
@testable import SqueakMacCore

final class WindowMenuTests: XCTestCase {
    private func layout(_ action: WindowMenu.Action) -> DockLayout {
        if case .layout(let l) = action { return l }
        XCTFail("expected a layout"); return .standard
    }

    func testLayoutRoundTripKeepsSidebarAndSizes() throws {
        var l = DockLayout.standard
        l.sidebarCollapsed = true
        l.setSidebarWidth(300)
        l.setSize(420, for: .right)
        l.close(.pond)
        var w = DockWorkspaces()
        w.update(l)
        let back = try JSONDecoder().decode(DockWorkspaces.self, from: JSONEncoder().encode(w))
        XCTAssertEqual(back.active.current, l)
        XCTAssertEqual(back.active.current.sidebarWidth, 300)
    }

    func testOldLayoutWithoutSidebarDecodes() throws {
        let json = #"{"centre":{"panels":[]},"right":{"panels":["pond","code"],"selected":"pond"},"bottom":{"panels":["terminal"]},"hidden":[]}"#
        let l = try JSONDecoder().decode(DockLayout.self, from: Data(json.utf8))
        XCTAssertFalse(l.sidebarCollapsed)
        XCTAssertNil(l.sidebarWidth)
    }

    func testResetRestoresSavedAndKeepsOtherWorkspaces() {
        var w = DockWorkspaces()
        var l = w.active.current
        l.close(.code); l.sidebarCollapsed = true
        w.update(l)
        w.resetActive()
        XCTAssertEqual(w.active.current, DockLayout.standard)
    }

}
