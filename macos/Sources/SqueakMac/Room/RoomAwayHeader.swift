import SqueakIcons
import SqueakMacCore
import SwiftUI

// Room v3, "While you were away": the first row of the feed's flow (not an overlay), collapsible and closable for this visit.
// The daemon words every line (`GET .../room/away`); a click on a line scrolls to its card (or post) and flashes it, and a line
// that names a chat also offers "Open chat". Nothing is drawn for an empty digest.

struct RoomAwayHeader: View {
    let digest: AwayDigest
    @Binding var state: AwayState
    let jump: (AwayItem) -> Void
    let openChat: (String) -> Void
    /// A Member's Allow once on an item that carries one (nil for an Owner: the card is where they decide).
    var allow: ((String, String) -> Void)?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(spacing: 0) {
            header
            if !state.collapsed {
                ForEach(digest.items) { item in
                    Rectangle().fill(Theme.line).frame(height: 1)
                    row(item)
                }
            }
        }
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line).allowsHitTesting(false) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
        .roomSideInsets()
        .padding(.vertical, 8)
        .accessibilityElement(children: .contain).accessibilityLabel(AwayDigest.title)
    }

    private var header: some View {
        HStack(spacing: 8) {
            Lucide(.clock, size: 14, color: Theme.muted)
            Text(verbatim: AwayDigest.title).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
            TimelineView(.periodic(from: .now, by: 60)) { ctx in
                if let away = digest.away(now: ctx.date) { Text(verbatim: away).font(.system(size: 12)).foregroundStyle(Theme.muted) }
            }
            if let needs = digest.needsLine {
                HStack(spacing: 4) {
                    Lucide(.triangleAlert, size: 12, color: Theme.warning)
                    Text(verbatim: needs).font(.system(size: 12)).foregroundStyle(Theme.warning)
                }
            }
            Spacer(minLength: 8)
            iconButton(state.collapsed ? .chevronDown : .chevronUp, state.collapsed ? "Show what happened" : "Hide what happened") {
                withAnimation(reduceMotion ? nil : Motion.standard) { state.collapsed.toggle() }
            }
            iconButton(.x, "Close") { withAnimation(reduceMotion ? nil : Motion.standard) { state.dismissed = true } }
        }
        .padding(.horizontal, 14).frame(height: 40)
    }

    private func iconButton(_ icon: LucideName, _ label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Lucide(icon, size: 14, color: Theme.muted).frame(width: 24, height: 24).contentShape(Rectangle()) }
            .buttonStyle(.squeakPlain).help(label).accessibilityLabel(label)
    }

    private func row(_ item: AwayItem) -> some View {
        HStack(spacing: 10) {
            Button { jump(item) } label: {
                HStack(spacing: 10) {
                    icon(item.kind)
                    Text(verbatim: item.text).font(.system(size: 13)).foregroundStyle(Theme.ink).lineLimit(2).multilineTextAlignment(.leading)
                    Spacer(minLength: 8)
                    if item.target != nil { Lucide(.chevronRight, size: 12, color: Theme.subtle) }
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).disabled(item.target == nil)
            if let a = item.cardAction, let allow {
                switch a {
                case .allow(let taskId, let requestId):
                    Button { allow(taskId, requestId) } label: { Text("Allow once") }.buttonStyle(WorkButtonStyle(role: .primary))
                case .answer:
                    Button { jump(item) } label: { Text("Answer") }.buttonStyle(WorkButtonStyle(role: .primary))
                }
            }
            if let session = item.sessionId {
                Button { openChat(session) } label: { Text("Open chat") }
                    .buttonStyle(WorkButtonStyle(role: .secondary))
            }
        }
        .padding(.horizontal, 14).frame(minHeight: 34)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func icon(_ kind: AwayItem.Kind) -> some View {
        switch kind {
        case .needsYou: Lucide(.triangleAlert, size: 14, color: Theme.warning)
        case .landed: Lucide(.circleCheck, size: 14, color: Theme.success)
        case .failed: Lucide(.circleX, size: 14, color: Theme.negative)
        case .messages, .other: Lucide(.messageSquare, size: 14, color: Theme.muted)
        }
    }
}
