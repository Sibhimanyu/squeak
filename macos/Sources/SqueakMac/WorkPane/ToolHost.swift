import SqueakMacCore
import SwiftUI

// Spec 09 / ADR 0008: one view draws a rail tool's content, whatever holds it. A tool provides content (its list, and the
// picked item beside it) and never chooses its container: `ToolPopoutHost` (the popout from the rail) and the expanded tab
// (`PondItemPage`, kind `.tool`) both put this same view in place, so the two cannot drift.

/// Where a `ToolHost` is drawn. Chosen by the container, never by a tool view.
enum ToolContainer: Equatable {
    case popout
    case tab
}

struct ToolHost: View {
    @Environment(PondsModel.self) private var pondsModel
    let tool: RailTool
    let scope: WorkPaneScope
    let container: ToolContainer
    @Environment(AppModel.self) private var model

    private var popouts: RailPopoverState { .shared }

    /// The item shown beside the list: the popout's own pick, or what the tab was expanded with.
    private var selection: TabItem? {
        container == .popout ? popouts.state.pick : popouts.state.tabPick(tool)
    }

    var body: some View {
        Group {
            if tool == .notebook { notebook } else if tool == .people { people } else if tool == .cliq { CliqPondToolView(scope: scope, container: container) } else { listAndPreview }
        }
        .frame(maxHeight: .infinity)
        .background(Theme.bg)
    }

    /// The Pond's Memory (spec 10): a list that scrolls itself; the tab gives it a reading column. Whether this person may
    /// edit is the daemon's `edit-memory` verdict for the Pond.
    @ViewBuilder private var notebook: some View {
        if let workspace = model.pondWorkspace {
            PondMemoryView(project: workspace.project, canEdit: pondsModel.chrome(key: workspace.pond).can.allows(.editMemory))
                .frame(maxWidth: container == .tab ? 828 : .infinity, alignment: .leading)
                .frame(maxWidth: .infinity, alignment: .top)
        }
    }

    /// The Pond's People and Invite: the one existing view, in the popout's list width.
    @ViewBuilder private var people: some View {
        if case .pond(let p) = scope {
            RoomPeopleView(key: pondsModel.key(forProject: p.projectId)).frame(maxWidth: container == .popout ? .infinity : CGFloat(ToolPopoutMetrics.listWidth), alignment: .leading).frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    private var listAndPreview: some View {
        HStack(spacing: 0) {
            list.environment(\.railListFillsWidth, container == .popout && selection == nil)
            if tool.hasPreview {
                Rectangle().fill(Theme.line).frame(width: 1).opacity(selection == nil && container == .popout ? 0 : 1)
                preview
            }
        }
    }

    @ViewBuilder private var list: some View {
        let pick: (TabItem) -> Void = { popouts.pick($0, in: container, tool: tool) }
        switch tool {
        case .changes: RailChangesPopover(scope: scope, pick: pick)
        case .files: RailFilesPopover(scope: scope, pick: pick)
        case .artifacts: RailArtifactsPopover(scope: scope, pick: pick)
        case .streams: StreamsToolView(container: container)
        case .tasks: TasksToolView(container: container)
        case .terminal: TerminalToolView(scope: scope)
        case .notebook, .people, .cliq: EmptyView()
        }
    }

    /// The popout shows the preview only once something is picked (it grows then); the tab always has the room.
    @ViewBuilder private var preview: some View {
        if let selection, let workspace = model.pondWorkspace {
            PondItemPage(item: selection, workspace: workspace, composer: false)
                .frame(width: container == .popout ? CGFloat(ToolPopoutMetrics.previewWidth) - 1 : nil)
                .frame(maxWidth: container == .popout ? nil : .infinity)
        } else if container == .tab {
            Text("Pick something to read it here.").font(Typo.body).foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
