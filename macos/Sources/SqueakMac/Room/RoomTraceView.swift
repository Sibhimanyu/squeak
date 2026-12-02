import SqueakIcons
import SqueakMacCore
import SwiftUI

/// Squeak's one-line trace of a Duck's direct-chat turn ("Upma changed the timer for Sibhi"), drawn collapsed like the mock
/// (`docs/mocks/2026-11-30/room`): a chevron, the line in muted 12 point on one row, and Details. Details goes to the Duck's chat
/// turn when the row can reach it; otherwise it opens the line in place (the whole line, then Hide).
struct RoomTraceLine: View {
    let trace: RoomTrace
    /// Opens the Duck's chat at the turn (the line's own open-the-turn action); nil when the line names no turn.
    let open: (() -> Void)?
    @State private var expanded = false

    private var text: String { trace.text }

    /// A system line (`.trace .sl` in the mock): left aligned, the Duck's mini avatar, no name or time header, 12 pt muted text.
    var body: some View {
        HStack(alignment: .center, spacing: 7) {
            Lucide(expanded ? .chevronDown : .chevronRight, size: 12, color: Theme.subtle).accessibilityHidden(true)
            DuckAvatar(sessionId: trace.sessionId, agent: trace.agent, size: CGFloat(RoomRowPlan.miniAvatar))
            Text(verbatim: text).font(.system(size: CGFloat(RoomRowPlan.systemTextSize))).foregroundStyle(Theme.muted)
                .lineLimit(expanded ? nil : 1).truncationMode(.tail)
                .fixedSize(horizontal: false, vertical: expanded)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button { if let open { open() } else { expanded.toggle() } } label: {
                Text(open == nil && expanded ? "Hide" : "Details").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.info)
                    .frame(minHeight: 22).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
        }
        .padding(.horizontal, CGFloat(RoomRowPlan.systemPad))
        .frame(minHeight: CGFloat(RoomRowPlan.systemMinHeight))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(text)
    }
}
