import SqueakIcons
import SqueakMacCore
import SwiftUI

// Spec 09 / DESIGN.md "Toolbar popouts": every rail tool opens as one popout anchored to its toolbar icon, in the one popover
// style (`PopoverChrome`, presented by `squeakPopout`). Header: the tool's name, a short count or status, Expand and a ⋯ menu
// ("Open as tab"). Then `ToolHost` with the tool's content, and a footer only when the tool has actions. Where it goes and how
// big it is comes from Core (`PopoutPlacement`, `PopoutSize`). This file is the only place a rail tool gets a popout (a source
// scan in WorkPaneTests keeps it so).

extension View {
    /// Anchors the tool's popout to this rail icon.
    func toolPopout(_ tool: RailTool, scope: WorkPaneScope) -> some View {
        modifier(ToolPopoutAnchor(tool: tool, scope: scope))
    }
}

private struct ToolPopoutAnchor: ViewModifier {
    let tool: RailTool
    let scope: WorkPaneScope
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        let popouts = RailPopoverState.shared
        let size = PopoutSize.desired(tool, grown: popouts.isOpen(tool) && popouts.state.isGrown)
        // Captured here: the panel's own hosting view does not inherit this view's environment objects by itself.
        let appModel = model
        content.squeakPopout(isPresented: Binding(get: { popouts.isOpen(tool) }, set: { popouts.set(tool, open: $0) }), size: size, edge: .leading,
                             escapeCloses: tool != .terminal) {
            ToolPopoutContent(tool: tool, scope: scope).environment(appModel)
        }
    }
}

private struct ToolPopoutContent: View {
    let tool: RailTool
    let scope: WorkPaneScope
    @Environment(AppModel.self) private var model
    @Environment(ArtifactsStore.self) private var artifacts

    var body: some View {
        let popouts = RailPopoverState.shared
        PopoverChrome(header: { header }, content: {
            ToolHost(tool: tool, scope: scope, container: .popout)
        })
        .animation(Motion.standard, value: popouts.state.isGrown)
    }

    private var header: some View {
        PopoutHeaderRow(symbol: tool.symbol, title: tool.title, status: status, canExpand: tool.canExpand,
                        showsOpenAsTab: ExpandedHeaderPlan(tool: tool, host: .popout, alreadyTab: model.isPinned(.tool(tool))).showsOpenAsTab,
                        expand: { RailPopoverState.shared.expand(model: model) },
                        openAsTab: { RailPopoverState.shared.close(); model.pinPondItem(.tool(tool)) })
    }

    private var statusCount: Int? {
        switch tool {
        case .changes: RailChanges.total(RailChangesSource.sections(scope: scope, model: model))
        case .artifacts: model.pondWorkspace.map { artifacts.model(for: $0.project.id).items.count }
        case .streams: model.pondWorkspace.map { StreamsToolPlan(StreamLookup.streams(in: model.pondStreams, projectId: $0.project.id)).activeCount }
        default: nil
        }
    }

    private var status: String? {
        // Tasks: the daemon's own short count ("2 need you").
        if tool == .tasks, let id = model.pondWorkspace?.project.id { return TasksViewStore.shared.model(for: id).view?.headline }
        return PopoutStatus.line(tool, count: statusCount)
    }
}

/// The popout's header: the tool's name, a short count or status, Expand, and ⋯ ("Open as tab" pins the tool as a tab: the explicit
/// way to make one; a plain click never does).
struct PopoutHeaderRow: View {
    let symbol: String
    let title: String
    var status: String?
    var canExpand = true
    /// The visible "Open as tab" icon (`ExpandedHeaderPlan`); the menu keeps its entry either way.
    var showsOpenAsTab = true
    let expand: () -> Void
    let openAsTab: () -> Void

    var body: some View {
        HStack(spacing: Space.s) {
            Image(systemName: symbol).font(.system(size: 14)).foregroundStyle(Theme.muted).accessibilityHidden(true)
            Text(verbatim: title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
            if let status { Text(verbatim: status).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1) }
            Spacer(minLength: Space.m)
            if canExpand { ExpandButton(action: expand) }
            if showsOpenAsTab { OpenAsTabButton(action: openAsTab) }
            SqueakMenu {
                Button(action: openAsTab) { Text("Open as tab") }
            } label: {
                Lucide(.ellipsis, size: 14, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .accessibilityLabel("More")
        }
        .padding(.horizontal, Space.m).frame(height: 44)
    }
}

/// Expand in the popout's header: the tool full size (the Stage for Changes, Files and Canvas; a full page for the rest).
private struct ExpandButton: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "arrow.up.right").font(.system(size: 12, weight: .medium))
                .foregroundStyle(hovering ? Theme.ink : Theme.muted)
                .frame(width: 28, height: 28)
                .background(hovering ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .help("Expand")
        .accessibilityLabel("Expand")
    }
}
