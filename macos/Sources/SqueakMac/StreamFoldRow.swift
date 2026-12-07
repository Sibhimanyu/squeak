import SqueakIcons
import SqueakMacCore
import SwiftUI

/// A folded group in the sidebar under the Streams: "Finished \u{00B7} 5". An optional action sits at
/// the trailing edge ("Clean up").
struct StreamFoldRow: View {
    let title: String
    let open: Bool
    var indent: CGFloat = 40
    var action: (title: String, run: () -> Void, disabled: Bool)?
    let toggle: () -> Void
    @State private var hovering = false

    var body: some View {
        HStack(spacing: 4) {
            Button(action: toggle) {
                HStack(spacing: 8) {
                    Lucide(.chevronRight, size: 12, color: Theme.subtle).rotationEffect(.degrees(open ? 90 : 0)).frame(width: 16, height: 16)
                    Text(verbatim: title).font(.system(size: 13)).foregroundStyle(Theme.muted)
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel(title).accessibilityValue(open ? "Expanded" : "Collapsed")
            if let action {
                Button(action.title, action: action.run).buttonStyle(.borderless).font(.system(size: 12, weight: .semibold))
                    .disabled(action.disabled).help("Removes the folders of finished Streams and keeps their branches")
            }
        }
        .padding(.leading, indent).padding(.trailing, 10)
        .frame(height: 34)
        .sidebarRowWash(selected: false, hovering: hovering)
        .onHover { hovering = $0 }
        .transition(Motion.fold)
    }
}
