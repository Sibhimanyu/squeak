import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md "The one popover style": every popover, picker and toolbar popout looks like the sidebar's "⋯" menu (`SqueakMenu`):
// the surface colour, a 1pt light border, the menu radius (`SqueakPanelStyle.radius`, 8pt), no arrow, 34pt rows with a subtle filled rounded rect under the
// pointer, separators inset from the edges, regular 13pt text, a trailing checkmark.
//
// Presentation is the menu's own: a borderless child `NSPanel` that `PopoutPlacement` (Core) places. `SwiftUI.popover` and
// `NSPopover` cannot draw without an arrow, and the menus already run on the panel, so one presenter serves all of them
// (nested menus, Esc, outside click and the window-moved dismissal come with it). `OnePopoverStyleTests` keeps the system
// popover out of the app.

enum PopoverStyle {
    static let radius: CGFloat = SqueakPanelStyle.radius
    static let row: CGFloat = 34
    static let inset: CGFloat = 6
}

/// The surface every popover draws on. Fills the panel it is given.
struct PopoverSurface: ViewModifier {
    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: PopoverStyle.radius)
        content
            .background(Theme.surface, in: shape)
            .clipShape(shape)
            .overlay(shape.strokeBorder(Theme.line, lineWidth: 1))
    }
}

/// A popout's frame: header, content, footer (only when it has actions). The content fills what is left and scrolls inside.
struct PopoverChrome<Header: View, Content: View, Footer: View>: View {
    @ViewBuilder var header: Header
    @ViewBuilder var content: Content
    @ViewBuilder var footer: Footer

    var body: some View {
        VStack(spacing: 0) {
            header
            PopoverSeparator()
            content.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            if Footer.self != EmptyView.self {
                PopoverSeparator()
                footer.padding(.horizontal, Space.m).padding(.vertical, Space.s)
            }
        }
        .modifier(PopoverSurface())
    }
}

extension PopoverChrome where Footer == EmptyView {
    init(@ViewBuilder header: () -> Header, @ViewBuilder content: () -> Content) {
        self.header = header(); self.content = content(); self.footer = EmptyView()
    }
}

/// A separator that stops short of both edges.
struct PopoverSeparator: View {
    var body: some View {
        Rectangle().fill(Theme.line).frame(height: 1).padding(.horizontal, Space.m).accessibilityHidden(true)
    }
}

/// One row: 34pt, the label left, an optional trailing checkmark or detail, a filled rounded rect under the pointer.
struct PopoverRow<Label: View>: View {
    var checked: Bool?
    var detail: String?
    var role: ButtonRole?
    var disabled = false
    let action: () -> Void
    @ViewBuilder var label: Label
    @State private var hovering = false

    var body: some View {
        Button(role: role, action: action) {
            HStack(spacing: Space.s) {
                label.font(.system(size: 13)).lineLimit(1)
                Spacer(minLength: Space.m)
                if let detail { Text(verbatim: detail).font(.system(size: 12)).foregroundStyle(Theme.subtle) }
                if let checked { Lucide(.check, size: 14, color: Theme.ink).opacity(checked ? 1 : 0) }
            }
            .foregroundStyle(role == .destructive ? Theme.negative : Theme.ink)
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, minHeight: PopoverStyle.row, alignment: .leading)
            .background(hovering && !disabled ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
            .contentShape(Rectangle())
            .opacity(disabled ? 0.4 : 1)
        }
        .buttonStyle(.squeakPlain)
        .disabled(disabled)
        .onHover { hovering = $0 }
        .accessibilityAddTraits(checked == true ? .isSelected : [])
    }
}

extension View {
    /// A drop-in for the system popover (same arguments): same surface as the sidebar's menu, no arrow. `arrowEdge` is the anchor's
    /// edge the popover sits on, as before. The content sets its own size; the panel follows it and `PopoutPlacement` keeps it
    /// inside the window's screen.
    func squeakPopover<Content: View>(isPresented: Binding<Bool>, arrowEdge: Edge = .bottom, takesKey: Bool = true,
                                      @ViewBuilder content: @escaping () -> Content) -> some View {
        background(SqueakPanelAnchor(presented: isPresented, popout: SqueakPopoutConfig(edge: Self.edge(arrowEdge), takesKey: takesKey)) { resize in
            SizedPopoverContent(report: resize, content: content)
        })
    }

    /// A popout of a fixed desired size (the toolbar tools): the panel is `PopoutPlacement`'s plan and the content fills it.
    func squeakPopout<Content: View>(isPresented: Binding<Bool>, size: CGSize, edge: Edge = .leading, escapeCloses: Bool = true,
                                     @ViewBuilder content: @escaping () -> Content) -> some View {
        background(SqueakPanelAnchor(presented: isPresented, popout: SqueakPopoutConfig(edge: Self.edge(edge), takesKey: false, escapeCloses: escapeCloses)) { resize in
            FixedPopoutContent(size: size, report: resize, content: content)
        })
    }

    private static func edge(_ edge: Edge) -> PopoutPlacement.Edge {
        switch edge {
        case .leading: .leading
        case .trailing: .trailing
        case .top: .top
        case .bottom: .bottom
        }
    }
}

struct SizedPopoverContent<Content: View>: View {
    let report: (CGSize) -> Void
    @ViewBuilder var content: Content
    init(report: @escaping (CGSize) -> Void, @ViewBuilder content: () -> Content) { self.report = report; self.content = content() }

    @State private var ideal: CGSize = .zero

    /// The surface is always as big as the content wants (reported to the panel, which grows to it). Only when the screen has less
    /// room than that does the content scroll inside the surface; it is never clipped.
    var body: some View {
        GeometryReader { outer in
            let room = max(outer.size.height - 2 * SqueakPanelStyle.inset, 0)
            let height = ideal == .zero ? nil : min(ideal.height, room > 1 ? room : ideal.height)
            ScrollView(.vertical) {
                content
                    .fixedSize()
                    .background(PopoverSizeReader { size in
                        guard size != ideal else { return }
                        ideal = size
                        report(SqueakPanelStyle.padded(size))
                    })
            }
            .scrollBounceBehavior(.basedOnSize)
            .frame(width: ideal == .zero ? nil : ideal.width, height: height)
            .modifier(PopoverSurface())
            .padding(SqueakPanelStyle.inset)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

private struct FixedPopoutContent<Content: View>: View {
    let size: CGSize
    let report: (CGSize) -> Void
    @ViewBuilder var content: Content
    init(size: CGSize, report: @escaping (CGSize) -> Void, content: () -> Content) { self.size = size; self.report = report; self.content = content() }

    var body: some View {
        content
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(SqueakPanelStyle.inset)
            .onAppear { report(SqueakPanelStyle.padded(size)) }
            .onChange(of: size) { _, new in report(SqueakPanelStyle.padded(new)) }
    }
}

/// Reports the size AppKit gives the view it is the background of: the content's ideal size (it sits behind `.fixedSize()` content).
/// A `GeometryReader` preference was the old route; it is coalesced by SwiftUI and can leave the panel at a stale, shorter size.
/// Every frame change here is reported, on the next main-queue turn (never from inside SwiftUI's layout pass).
struct PopoverSizeReader: NSViewRepresentable {
    let onChange: @MainActor (CGSize) -> Void

    func makeNSView(context: Context) -> ReaderView { ReaderView() }
    func updateNSView(_ view: ReaderView, context: Context) { view.onChange = onChange }

    final class ReaderView: NSView {
        var onChange: (@MainActor (CGSize) -> Void)?
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func setFrameSize(_ newSize: NSSize) {
            super.setFrameSize(newSize)
            guard newSize.width > 0, newSize.height > 0 else { return }
            Task { @MainActor [weak self] in self?.onChange?(newSize) }
        }
    }
}
