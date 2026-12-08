import AppKit
import SqueakMacCore
import SwiftUI

// DESIGN.md 8.12: the one slim icon rail on the right edge of the Dashboard, the Room and every Duck. One icon per tool
// (`RailTool`); the selected one (open list, current tab or shown pane) has the `selected` fill and a 3pt duck-yellow bar at
// the rail's edge; Changes carries the changed-file count.

struct WorkPaneRail: View {
    @Environment(PondsModel.self) private var pondsModel
    let scope: WorkPaneScope
    @Environment(AppModel.self) private var model
    @Environment(ArtifactsStore.self) private var artifacts

    var body: some View {
        let popovers = RailPopoverState.shared
        // While the Stage shows, the icon of its current kind is selected (the others switch kind).
        let stage = model.stageOnScreen
        VStack(spacing: CGFloat(RailMetrics.spacing)) {
            // Flow per icon: Changes, Files and Artifacts open the one popout under the icon (pick an item: it previews beside the
            // list; Expand makes the tool a tab); Tasks previews the picked Task there (its Open Duck opens the Duck); Memory opens
            // the Pond Memory list in the same popout (a dot when Ducks added entries since you last looked); Terminal opens its popout (Expand makes it a tab; the shell keeps running).
            // Add-ons (Cliq) follow the built-in tools, only for the Ponds the daemon lists them for (`/state.railAddons`).
            ForEach(RailTool.shown(pondScope: scope.isPond, addons: DaemonRailAddon.ids(model.railAddons, pondId: railProjectId))) { tool in
                switch tool.opens {
                case .popout:
                    RailButton(title: tool.title, symbol: tool.symbol, selected: popovers.isOpen(tool) || StageRailHighlight.isSelected(tool, work: stage?.state.work, stageUp: stage?.state.isOpen ?? false), badge: badge(tool), dot: tool == .notebook && MemoryDot.shows(unseen: unseenMemory, open: popovers.isOpen(tool))) {
                        if PinModifiers.commandHeld, popovers.pin(tool) { return }
                        if tool == .terminal, !popovers.switchStage(tool) { TerminalActions.toggle(AppModel.shared) } else if tool != .terminal { popovers.toggle(tool) }
                    }
                    .help(tool.title)
                    .toolPopout(tool, scope: scope)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.top, CGFloat(RailMetrics.topPadding))
        .frame(width: WorkPaneMetrics.railWidth)
        .frame(maxHeight: .infinity)
        .pondWashGround()
        .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 1).ignoresSafeArea() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Rail")
        // The lists behind the icons (and the Changes badge) are kept loaded while this page shows, so they open at once.
        .task(id: scope.key) { await RailWarmer.keepWarm(scope: scope, model: model, artifacts: artifacts) }
        // The page changed: a list belongs to the page it was opened on.
        .onChange(of: scope.key) { RailPopoverState.shared.close() }
    }

    /// Entries Ducks added to this Pond's Memory since this person last opened it (the daemon's `/state.pondMemory`).
    private var unseenMemory: Int? { railProjectId.flatMap { model.pondMemoryUnseen[$0] } }

    /// The Pond's project id this rail belongs to (a Duck's rail follows its Duck's Pond).
    private var railProjectId: String? {
        switch scope {
        case .pond(let p): p.projectId
        case .duck(let s): pondsModel.key(of: s).flatMap { pondsModel.native(key: $0)?.id }
        }
    }

    private func badge(_ tool: RailTool) -> String? {
        guard tool == .changes else { return nil }
        return WorkPaneMetrics.badge(count: RailChanges.total(RailChangesSource.sections(scope: scope, model: model)))
    }
}

private struct RailButton: View {
    let title: String
    let symbol: String
    let selected: Bool
    let badge: String?
    /// A mark with no number: Ducks added something here since you last looked (Memory).
    var dot = false
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: 16, weight: .regular))
                .foregroundStyle(selected || hovering ? Theme.ink : Theme.muted)
                .frame(width: 40, height: 40)
                .background(selected ? Theme.selected : (hovering ? Theme.selected.opacity(0.5) : .clear), in: RoundedRectangle(cornerRadius: Radius.control))
                .overlay(alignment: .topTrailing) {
                    if let badge {
                        Text(badge).font(.system(size: 10, weight: .semibold)).monospacedDigit().foregroundStyle(Theme.ink)
                            .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                            .background(Theme.duck, in: Capsule())
                            .offset(x: 4, y: -2)
                    }
                }
                .overlay(alignment: .topTrailing) {
                    if dot { Circle().fill(Theme.duck).frame(width: 8, height: 8).offset(x: -6, y: 6) }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .overlay(alignment: .leading) {
            if selected { Capsule().fill(Theme.duck).frame(width: 3, height: 22).offset(x: -1) }
        }
        .frame(width: WorkPaneMetrics.railWidth)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .animation(Motion.quick, value: selected)
        .accessibilityLabel(dot ? "\(title), new entries" : (badge.map { "\(title), \($0)" } ?? title))
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}
