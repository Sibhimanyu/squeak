import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct WorkPaneTests {
    @Test func badgesAndKeys() {
        #expect(WorkPaneMetrics.badge(count: nil) == nil)
        #expect(WorkPaneMetrics.badge(count: 0) == nil)
        #expect(WorkPaneMetrics.badge(count: 7) == "7")
        #expect(WorkPaneMetrics.badge(count: 250) == "99+")
        #expect(WorkPaneMetrics.duckKey(duckId: "d1", sessionKey: "s") == "duck:d1")
        #expect(WorkPaneMetrics.duckKey(duckId: nil, sessionKey: "s") == "chat:s")
    }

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

    @Test func noToolStillOpensASidePane() throws {
        for tool in RailTool.allCases { #expect(tool.opens == .popout) }
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("SqueakMac/WorkPane/WorkPanePane.swift").path))
        #expect(!FileManager.default.fileExists(atPath: root.appendingPathComponent("SqueakMac/WorkPane/WorkPaneStore.swift").path))
        let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var hits: [String] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for needle in ["WorkPanePane", "WorkPaneStore", "WorkPaneView", "struct WorkPane:", "case .pane:"] where text.contains(needle) {
                hits.append("\(url.lastPathComponent): \(needle)")
            }
        }
        #expect(hits.isEmpty, "\(hits)")
    }

    /// The shell belongs to the store (`TerminalHost`), never to a view: the popout's and the tab's content only attach the
    /// host's view, and nothing in them ends a shell when they go away.
    @Test func theTerminalViewsNeverOwnOrEndAShell() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        for name in ["WorkPane/TerminalToolView.swift", "TerminalPanel.swift"] {
            let text = try String(contentsOf: root.appendingPathComponent(name), encoding: .utf8)
            for needle in ["hangUp", "requestClose", ".remove(workspace", "LocalProcessTerminalView(", "startProcess"] {
                #expect(!text.contains(needle), "\(name) must not own a shell: \(needle)")
            }
        }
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

    @Test func everyListToolOpensAsAPopoutAndTheRailTogglesIt() {
        var state = ToolPopoutState()
        for tool in [RailTool.changes, .files, .artifacts, .tasks, .notebook] {
            #expect(tool.opens == .popout)
            state.toggle(tool)
            #expect(state.isOpen(tool))
            #expect(!state.isGrown)
            state.toggle(tool)
            #expect(state.open == nil)
        }
    }

    @Test func pickingPreviewsInsideThePopoutWhichGrows() {
        var state = ToolPopoutState()
        state.toggle(.changes)
        #expect(ToolPopoutMetrics.width(grown: state.isGrown) == ToolPopoutMetrics.listWidth)
        state.pick(.diff(session: "s", path: "a.swift"))
        #expect(state.open == .changes)
        #expect(state.isGrown)
        #expect(ToolPopoutMetrics.width(grown: true) == ToolPopoutMetrics.listWidth + ToolPopoutMetrics.previewWidth)
        // Another tool opens fresh: no preview carried over.
        state.toggle(.files)
        #expect(state.pick == nil)
    }

    @Test func popoutSizesFollowTheMock() {
        #expect(ToolPopoutMetrics.width(grown: false) == 340)
        #expect(ToolPopoutMetrics.width(grown: true) == 740)
        #expect(ToolPopoutMetrics.height == 460)
    }

    @Test func pickingATaskPreviewsItInThePopoutAndExpandKeepsTheSelection() {
        var state = ToolPopoutState()
        state.toggle(.tasks)
        state.pick(.task("t1"))
        #expect(state.isGrown && state.pick == .task("t1"))
        let made = state.expand()
        #expect(made == ToolPopoutState.Expansion(tab: .tool(.tasks), selection: .task("t1")))
        #expect(state.open == nil && state.tabPick(.tasks) == .task("t1"))
        // A picked Task is a selection, never a tab of its own.
        #expect(!TabItem.task("t1").isPondItem)
    }

    @Test func openDuckStillResolvesTheDuckOfAPickedTask() {
        let rows = [
            RailTaskRow(id: "t1", title: "A", state: .working, duckName: "Pip", duckSessionId: "s1"),
            RailTaskRow(id: "t2", title: "B", state: .waiting, duckName: nil, duckSessionId: nil),
        ]
        #expect(RailTasks.duckSessionId(forTask: "t1", in: rows) == "s1")
        #expect(RailTasks.duckSessionId(forTask: "t2", in: rows) == nil)
        #expect(RailTasks.duckSessionId(forTask: "gone", in: rows) == nil)
    }

    @Test func theNotebookOpensAsAPopoutWithExpandButNoPreview() {
        var state = ToolPopoutState()
        state.toggle(.notebook)
        #expect(state.isOpen(.notebook) && !state.isGrown)
        #expect(RailTool.notebook.canExpand && !RailTool.notebook.hasPreview)
        state.pick(.file("x"))
        #expect(state.pick == nil)
        #expect(state.expand() == ToolPopoutState.Expansion(tab: .tool(.notebook), selection: nil))
    }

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

    /// Tools provide content, never containers: only the popout host (and the strip's own menus) may choose a popout.
    @Test func noToolViewChoosesItsOwnContainer() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let walker = try #require(FileManager.default.enumerator(at: root.appendingPathComponent("WorkPane"), includingPropertiesForKeys: nil))
        var hits: [String] = []
        var seen = 0
        for case let url as URL in walker where url.pathExtension == "swift" {
            seen += 1
            let name = url.lastPathComponent
            // The host owns the container; the tab strip's ⋯ and rename menus are strip chrome, not tools.
            if name == "ToolPopoutHost.swift" || name == "PondWorkspaceTabStrip.swift" { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            for needle in [".popover(", ".squeakPopover(", ".squeakPopout(", ".sheet(", "NSPopover"] where text.contains(needle) { hits.append("\(name): \(needle)") }
        }
        // The Notebook is hosted through ToolHost now: its own view must not pick a container either.
        let notebook = try String(contentsOf: root.appendingPathComponent("Ponds/PondMemoryView.swift"), encoding: .utf8)
        for needle in [".popover(", ".squeakPopover(", ".squeakPopout(", ".sheet(", "NSPopover"] where notebook.contains(needle) { hits.append("PondMemoryView.swift: \(needle)") }
        #expect(seen > 5)
        #expect(hits.isEmpty, "\(hits)")
    }
}
