import SqueakMacCore
import SwiftUI

// Spec 09 / DESIGN.md 8.12: the one popout every rail tool opens as, anchored to its rail icon. A header (the tool's icon and
// name, and Expand on the right), then `ToolHost` with the tool's list; picking an item previews it beside the list and the
// popout grows. Expand turns the tool, with its selected item, into a Pond tab. A click outside closes it. This file is the
// only place a rail tool gets a popover (a source scan in WorkPaneTests keeps it so).

extension View {
    /// Anchors the tool's popout to this rail icon.
    func toolPopout(_ tool: RailTool, scope: WorkPaneScope) -> some View {
        modifier(ToolPopoutAnchor(tool: tool, scope: scope))
    }
}

private struct ToolPopoutAnchor: ViewModifier {
    let tool: RailTool
    let scope: WorkPaneScope

    func body(content: Content) -> some View {
        let popouts = RailPopoverState.shared
        content.popover(isPresented: Binding(get: { popouts.isOpen(tool) }, set: { popouts.set(tool, open: $0) }), arrowEdge: .leading) {
            ToolPopoutContent(tool: tool, scope: scope)
        }
    }
}

private struct ToolPopoutContent: View {
    let tool: RailTool
    let scope: WorkPaneScope
    @Environment(AppModel.self) private var model

    var body: some View {
        let popouts = RailPopoverState.shared
        let grown = popouts.state.isGrown
        VStack(spacing: 0) {
            header
            Rectangle().fill(Theme.line).frame(height: 1)
            ToolHost(tool: tool, scope: scope, container: .popout)
        }
        .frame(
            width: CGFloat(tool == .terminal ? ToolPopoutMetrics.terminalWidth : ToolPopoutMetrics.width(grown: grown)),
            height: CGFloat(tool == .terminal ? ToolPopoutMetrics.terminalHeight : ToolPopoutMetrics.height), alignment: .topLeading)
        .background(Theme.bg)
        .animation(Motion.standard, value: grown)
    }

    private var header: some View {
        HStack(spacing: Space.s) {
            Image(systemName: tool.symbol).font(.system(size: 14)).foregroundStyle(Theme.muted).accessibilityHidden(true)
            Text(verbatim: tool.title).font(Typo.label).foregroundStyle(Theme.ink)
            Spacer(minLength: Space.m)
            if tool.canExpand { ExpandButton { RailPopoverState.shared.expand(model: model) } }
        }
        .padding(.horizontal, Space.m).frame(height: 40)
    }
}

/// "Expand" in the popout's header: the same tool as a Pond tab, with its selected item.
private struct ExpandButton: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: "arrow.up.left.and.arrow.down.right").font(.system(size: 11))
                Text("Expand").font(.system(size: 12))
            }
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 10).padding(.vertical, 4)
            .background(hovering ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.chip))
            .overlay(RoundedRectangle(cornerRadius: Radius.chip).stroke(Theme.lineStrong, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .help("Expand into a tab")
        .accessibilityLabel("Expand into a tab")
    }
}
