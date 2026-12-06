import SwiftUI

/// The one visible "Open as tab" control of every expanded view's header (the Stage's work, a toolbar popout): an icon next to the
/// ellipsis menu, which keeps its own entry. It runs the existing pin path (`pinPondItem`, ADR 0014); whether it is drawn at all is
/// `ExpandedHeaderPlan.showsOpenAsTab` (hidden when the view already is a tab). Click is the same as a Command-click on the item.
struct OpenAsTabButton: View {
    let action: () -> Void
    @State private var hovering = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "rectangle.badge.plus").font(.system(size: 12, weight: .medium))
                .foregroundStyle(hovering ? Theme.ink : Theme.muted)
                .frame(width: 28, height: 28)
                .background(hovering ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .animation(Motion.quick, value: hovering)
        .help("Open as tab")
        .accessibilityLabel("Open as tab")
    }
}
