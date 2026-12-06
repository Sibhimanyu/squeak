import Foundation
import Observation
import SqueakMacCore

// DESIGN.md 8.12: which rail popover is open. One at a time, never saved, never pinned: it closes when an item is picked,
// when the person clicks away or presses Esc, and when the page changes.

@MainActor @Observable
final class RailPopoverState {
    static let shared = RailPopoverState()
    /// The pure popout state (`ToolPopoutState`): which tool is open, what it previews, what each expanded tab shows.
    private(set) var state = ToolPopoutState()
    var open: RailTool? { state.open }
    /// Set by a Duck's Stream chip: the Changes list shows that Stream only. Cleared whenever the list closes, so the rail's own
    /// Changes button always opens the whole list.
    var changesFilter: RailChangeFilter?

    /// With the Stage up the toolbar's icons switch what the Stage shows (the kind's last work, else that tool's list) instead of opening a popout.
    func toggle(_ tool: RailTool) {
        if PinModifiers.commandHeld, pin(tool) { return }
        if switchStage(tool) { return }
        changesFilter = nil; state.toggle(tool)
    }

    /// True when the Stage is up and took the icon (Tasks and People have no full view there and open their popout as before).
    func switchStage(_ tool: RailTool) -> Bool {
        guard StageWork.tool(tool).tabItem != nil, let stage = AppModel.shared.stageOnScreen, stage.switchTool(tool) else { return false }
        changesFilter = nil
        return true
    }
    /// ⌘-click on a toolbar icon pins the tool directly (ADR 0014), whatever the tool: its own full view as a tab.
    func pin(_ tool: RailTool) -> Bool {
        let item = StageWork.tool(tool).tabItem ?? .tool(tool)
        return AppModel.shared.pinPondItem(item)
    }

    func close() { changesFilter = nil; state.close() }

    func isOpen(_ tool: RailTool) -> Bool { state.isOpen(tool) }
    func set(_ tool: RailTool, open on: Bool) {
        state.set(tool, open: on)
        if !on && !state.isOpen(tool) { changesFilter = nil }
    }

    /// A chip was clicked: opens Changes narrowed to its Stream (or the Pond's own folder).
    func showChanges(_ filter: RailChangeFilter) { changesFilter = filter; state.set(.changes, open: true) }

    /// A row was picked: previews in the popout (or in the expanded tab of `tool`).
    func pick(_ item: TabItem, in container: ToolContainer, tool: RailTool) {
        // ⌘-click on a row pins it directly (ADR 0014).
        if PinModifiers.commandHeld, item.kind != .task, AppModel.shared.pinPondItem(item) { return }
        switch container {
        case .popout:
            // A tool the Stage has a view for opens the item there (a click on a changed file shows its diff in the Stage); the
            // rest (Tasks) preview inside the popout.
            if StageWork.tool(tool).tabItem != nil, state.isOpen(tool) {
                state.close(); changesFilter = nil
                AppModel.shared.expandToStage(tool: tool, picked: item)
            } else { state.pick(item) }
        case .tab: state.pickInTab(tool, item)
        }
    }

    /// Expand: the popout's tool, with its selected item, fills the window as the Stage (a tool with no full view there stays a pin).
    func expand(model: AppModel) {
        var next = state
        guard let made = next.expand() else { return }
        state = next
        changesFilter = nil
        guard let tool = made.tab.railTool else { model.pinPondItem(made.tab); return }
        model.expandToStage(tool: tool, picked: made.selection)
    }

    func tabClosed(_ tool: RailTool) { state.tabClosed(tool) }
}

/// Every Duck's changed files in a Pond, from the host (`GET /native/projects/<id>/changes`). Kept warm by the rail from the
/// moment a Pond page shows (`RailWarmer`), so the Changes list opens from what is already here; a list that opens reads
/// again quietly and the rows change in place. The rows are built off the main thread when the answer arrives.
@MainActor @Observable
final class PondChangesModel {
    private(set) var changes: HostPondChanges?
    /// The list's rows, built once per host answer (no chats filled in; `RailChanges.keyed` does that when drawing).
    private(set) var sections: [RailChangeSection] = []
    private(set) var loaded = false
    @ObservationIgnored private var lastRead: Date?
    @ObservationIgnored private var running: Task<Void, Never>?

    func refresh(projectId: String, host: NativeHostClient, force: Bool = false, cached: Bool = false) async {
        // 60 s apart on its own (the rail's 10 s loop asks often); the host's repository push forces a read at once.
        if !force, let lastRead, Date().timeIntervalSince(lastRead) < ChangesPresentation.refreshInterval { return }
        // One read at a time: a second ask waits for the one in flight instead of starting another on the host.
        if let running { await running.value; return }
        lastRead = Date()
        let task = Task { [weak self] in
            let read = try? await host.pondChanges(projectId: projectId, cached: cached)
            guard let self else { return }
            if read != self.changes {
                let built = await Task.detached(priority: .userInitiated) {
                    read.map { RailChanges.pondSections($0, sessions: [], mainSessionKey: nil) } ?? []
                }.value
                self.changes = read
                self.sections = built
            }
            self.loaded = true
        }
        running = task
        await task.value
        running = nil
    }
}

@MainActor @Observable
final class PondChangesStore {
    static let shared = PondChangesStore()
    @ObservationIgnored private var models: [String: PondChangesModel] = [:]
    func model(for projectId: String) -> PondChangesModel {
        if let m = models[projectId] { return m }
        let m = PondChangesModel()
        models[projectId] = m
        return m
    }
}

/// Files Ducks opened or showed in each Pond (newest first), for the Files list's Recent. Held for the session; a restored
/// tab still shows through `RailRecentFiles.list(openTabs:)`.
@MainActor @Observable
final class RailRecentStore {
    static let shared = RailRecentStore()
    private var byPond: [String: RailRecentFiles] = [:]

    func note(_ item: TabItem, in projectId: String) {
        guard item.kind == .file else { return }
        byPond[projectId, default: RailRecentFiles()].note(item.id)
    }

    func ids(in projectId: String, openTabs: [TabItem]) -> [String] {
        byPond[projectId, default: RailRecentFiles()].list(openTabs: openTabs.filter { $0.kind == .file }.map(\.id))
    }
}
