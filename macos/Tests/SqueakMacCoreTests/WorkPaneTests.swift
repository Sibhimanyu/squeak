import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct WorkPaneTests {
    @Test func startsClosedAndDoesNotOpenBySwitchingOrResizing() {
        var p = WorkPane()
        p.switched(to: "a")
        p.setWidth(500, duck: "a")
        #expect(p.shown == nil)
        #expect(!p.isOpen)
    }

    @Test func theTerminalIconOpensThenClosesThePane() {
        var p = WorkPane()
        p.toggle(.terminal, duck: "a")
        #expect(p.shown == .terminal)
        p.toggle(.terminal, duck: "a")
        #expect(p.shown == nil)
        p.toggle(.terminal, duck: "a")
        #expect(p.shown == .terminal)
    }

    @Test func thePaneClosesOnSwitchingPageWithNoPin() {
        var p = WorkPane()
        p.open(.terminal, duck: "a")
        p.switched(to: "b")
        #expect(p.shown == nil)
        p.open(.terminal, duck: "b")
        p.switched(to: "a")
        #expect(p.shown == nil)
    }

    @Test func aPageOpeningTheTerminalSelectsItSoTheNextSwitchEventIsANoOp() {
        var p = WorkPane()
        p.switched(to: "a")
        p.open(.terminal, duck: "b")
        p.switched(to: "b")
        #expect(p.shown == .terminal)
    }

    @Test func widthIsRememberedPerPageAndClamped() {
        var p = WorkPane()
        p.setWidth(500, duck: "a")
        p.setWidth(10_000, duck: "b")
        p.setWidth(.nan, duck: "c")
        #expect(p.storedWidth(duck: "a") == 500)
        #expect(p.storedWidth(duck: "b") == WorkPaneMetrics.range.upperBound)
        #expect(p.storedWidth(duck: "c") == nil)
        p.resetWidth(duck: "a")
        #expect(p.storedWidth(duck: "a") == nil)
    }

    @Test func drawnWidthKeepsTheChatItsMinimum() {
        let roomy = WorkPaneMetrics.drawn(stored: 600, window: 1800, sidebar: 256)
        #expect(roomy == 600)
        let tight = WorkPaneMetrics.drawn(stored: 600, window: 1000, sidebar: 256)
        #expect(tight == max(WorkPaneMetrics.range.lowerBound, 1000 - 256 - WorkPaneMetrics.railWidth - PaneWidths.centreMin))
        #expect(WorkPaneMetrics.drawn(stored: nil, window: 2000, sidebar: 256) == WorkPaneMetrics.defaultWidth)
    }

    @Test func savedStateKeepsWidthsButNotOpenness() throws {
        var p = WorkPane()
        p.open(.terminal, duck: "a")
        p.setWidth(480, duck: "a")
        let back = try JSONDecoder().decode(WorkPane.self, from: JSONEncoder().encode(p))
        #expect(back.memory["a"] == WorkPane.Memory(view: .terminal, width: 480))
        #expect(!back.isOpen)
    }

    @Test func garbageSavedStateIsAnEmptyPane() throws {
        let back = try JSONDecoder().decode(WorkPane.self, from: Data(#"{"pinned":"x","memory":"nope"}"#.utf8))
        #expect(back.memory.isEmpty)
    }

    @Test func forgetDropsPagesThatAreGone() {
        var p = WorkPane()
        p.open(.terminal, duck: "a")
        p.open(.terminal, duck: "b")
        p.forget(keeping: ["b"])
        #expect(p.memory.keys.sorted() == ["b"])
    }

    @Test func badgesAndKeys() {
        #expect(WorkPaneMetrics.badge(count: nil) == nil)
        #expect(WorkPaneMetrics.badge(count: 0) == nil)
        #expect(WorkPaneMetrics.badge(count: 7) == "7")
        #expect(WorkPaneMetrics.badge(count: 250) == "99+")
        #expect(WorkPaneMetrics.duckKey(duckId: "d1", sessionKey: "s") == "duck:d1")
        #expect(WorkPaneMetrics.duckKey(duckId: nil, sessionKey: "s") == "chat:s")
    }

    @Test func oldSavedViewsAndThePinReadBackAsTheTerminalPane() throws {
        let json = #"{"pinned":true,"memory":{"a":{"view":"canvas","width":480},"b":{"view":"files"}}}"#
        let p = try JSONDecoder().decode(WorkPane.self, from: Data(json.utf8))
        #expect(p.memory["a"] == WorkPane.Memory(view: .terminal, width: 480))
        #expect(p.memory["b"]?.view == .terminal)
        #expect(WorkPaneView.allCases == [.terminal])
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
        #expect(!RailTool.terminal.canExpand)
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

    /// Tools provide content, never containers: only the popout host (and the strip's own menus) may choose a popover.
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
            for needle in [".popover(", ".sheet(", "NSPopover"] where text.contains(needle) { hits.append("\(name): \(needle)") }
        }
        // The Notebook is hosted through ToolHost now: its own view must not pick a container either.
        let notebook = try String(contentsOf: root.appendingPathComponent("Ponds/PondNotebookSection.swift"), encoding: .utf8)
        for needle in [".popover(", ".sheet(", "NSPopover"] where notebook.contains(needle) { hits.append("PondNotebookSection.swift: \(needle)") }
        #expect(seen > 5)
        #expect(hits.isEmpty, "\(hits)")
    }
}
