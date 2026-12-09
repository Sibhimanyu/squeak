import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct WorkPaneTests {
    // MARK: The Terminal is a rail tool (spec 09.3)

    @Test func theTerminalOpensAsAPopoutThatExpandsWithNoPreview() {
        #expect(RailTool.terminal.opens == .popout)
        #expect(RailTool.terminal.canExpand && !RailTool.terminal.hasPreview)
        var state = ToolPopoutState()
        state.toggle(.terminal)
        #expect(state.isOpen(.terminal) && !state.isGrown)
        #expect(ToolPopoutMetrics.terminalWidth > ToolPopoutMetrics.listWidth && ToolPopoutMetrics.terminalHeight < ToolPopoutMetrics.height)
        // A click outside closes it; the rail icon reopens it.
        state.outsideClick()
        #expect(state.open == nil)
        state.toggle(.terminal)
        #expect(state.expand() == ToolPopoutState.Expansion(tab: .tool(.terminal), selection: nil))
        #expect(state.open == nil)
    }

    /// Close, reopen and Expand are popout state only; the registry (what `TerminalHost` mirrors with live processes) keeps the
    /// same shell, so reopening or expanding shows the same session.
    @Test func closeReopenAndExpandKeepTheSameShell() {
        var registry = TerminalRegistry()
        var state = ToolPopoutState()
        let folder = "/p/repo"
        state.toggle(.terminal)
        let first = registry.show(folder)
        #expect(first.spawn)
        state.outsideClick()
        state.toggle(.terminal)
        let reopened = registry.show(folder)
        #expect(!reopened.spawn && reopened.tab.id == first.tab.id)
        let made = state.expand()
        #expect(made?.tab.railTool == .terminal)
        let inTab = registry.show(folder)
        #expect(!inTab.spawn && inTab.tab.id == first.tab.id)
        // Closing the tab drops the tab's selection only; the shell is still there.
        state.tabClosed(.terminal)
        #expect(registry.tabs(folder).map(\.id) == [first.tab.id])
        // Only closing the shell itself ends it.
        registry.close(folder, first.tab.id)
        #expect(registry.tabs(folder).isEmpty)
    }

    // MARK: Popout and Expand (spec 09.1)

    @Test func expandMakesATabWithTheSameSelectionAndClosesThePopout() {
        var state = ToolPopoutState()
        let item = TabItem.pondFile(root: "/r", path: "a.txt")
        state.toggle(.files)
        state.pick(item)
        let made = state.expand()
        #expect(made == ToolPopoutState.Expansion(tab: .tool(.files), selection: item))
        #expect(made?.tab.railTool == .files)
        #expect(state.open == nil && state.pick == nil)
        #expect(state.tabPick(.files) == item)
        // Picking inside the tab goes through the same host; closing the tab drops it and the next open is a popout.
        let other = TabItem.pondFile(root: "/r", path: "b.txt")
        state.pickInTab(.files, other)
        #expect(state.tabPick(.files) == other)
        state.tabClosed(.files)
        #expect(state.tabPick(.files) == nil)
        state.toggle(.files)
        #expect(state.isOpen(.files) && state.pick == nil)
    }

    @Test func expandWithNothingPickedStillOpensTheTabWithTheList() {
        var state = ToolPopoutState()
        state.toggle(.artifacts)
        #expect(state.expand() == ToolPopoutState.Expansion(tab: .tool(.artifacts), selection: nil))
    }

    @Test func anOutsideClickClosesThePopoutButNeverATab() {
        var state = ToolPopoutState()
        state.toggle(.changes)
        state.pick(.reviewAll(session: "s"))
        state.expand()
        state.toggle(.changes)
        state.outsideClick()
        #expect(state.open == nil && state.pick == nil)
        #expect(state.tabPick(.changes) != nil)
        state.set(.changes, open: true)
        state.set(.changes, open: false)
        #expect(state.open == nil)
    }

    @Test func expandedToolTabsKeepTheirIdentityPerToolAndRoundTrip() throws {
        let tab = TabItem.tool(.changes)
        #expect(tab != .tool(.files))
        #expect(tab.railTool == .changes)
        #expect(TabItem.notebook.railTool == nil)  // a Notebook tab saved before 09.2 still reads
        let back = try JSONDecoder().decode(TabItem.self, from: JSONEncoder().encode(tab))
        #expect(back == tab)
    }

}
