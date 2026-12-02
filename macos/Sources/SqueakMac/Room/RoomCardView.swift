import SwiftUI
import SqueakIcons
import SqueakMacCore
import SqueakMarkup

/// A Duck's Room post as a short card (spec 17, mock `docs/mocks/2026-11-30/room`): headline and status chip, up to four
/// points, a "For you" line, and Details, which opens the long write-up (`card.details`, else the post's `full_body`) in a
/// popover, never inline. Only drawn when the daemon serves `card` (flag `roomCards`); every other post stays its text row.
struct RoomCardView: View {
    let card: RoomCard
    let fullBody: String?
    @State private var showDetails = false

    private var details: String? { card.detailsText(fullBody: fullBody) }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(verbatim: card.headline).font(.system(size: 14.5, weight: .semibold)).foregroundStyle(Theme.ink)
                    .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                RoomCardStatusChip(status: card.status)
            }
            if !card.points.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(card.points.enumerated()), id: \.offset) { _, point in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(verbatim: "\u{2022}").foregroundStyle(Theme.subtle)
                            Text(verbatim: point).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true)
                        }
                        .font(.system(size: 14)).lineSpacing(3)
                    }
                }
                .padding(.top, 8).padding(.leading, 2)
            }
            if let forYou = card.forYou {
                (Text("For you: ").fontWeight(.semibold) + Text(verbatim: forYou))
                    .font(.system(size: 14)).foregroundStyle(Theme.ink).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(Theme.selected, in: RoundedRectangle(cornerRadius: Radius.control))
                    .padding(.top, 8)
            }
            if let details {
                Button { showDetails = true } label: {
                    Text("Details").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(minHeight: 22).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .padding(.top, 8)
                .popover(isPresented: $showDetails, arrowEdge: .bottom) {
                    ScrollView {
                        MessageText(markdown: details, style: .reading).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                    }
                    .frame(width: 520).frame(maxHeight: 420)
                }
            }
        }
        .padding(.horizontal, 16).padding(.vertical, 14)
        .frame(maxWidth: CGFloat(RoomRowPlan.cardWidth), alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.card))
        .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
        .padding(.top, 6)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(card.plain)
    }
}

/// The status as a quiet pill. Ready is `success` and In progress `working` (the mock); Blocked and Needs you keep muted words
/// with a `warning` triangle (DESIGN.md: a state colour is never body text, and red is failure only).
private struct RoomCardStatusChip: View {
    let status: RoomCardStatus

    private var tint: Color {
        switch status {
        case .ready: Theme.success
        case .inProgress: Theme.working
        case .done, .blocked, .needsYou, .other: Theme.muted
        }
    }

    var body: some View {
        HStack(spacing: 4) {
            if status.waitsOnYou { Lucide(.triangleAlert, size: 11, color: Theme.warning) }
            Text(verbatim: status.words).font(.system(size: 12, weight: .semibold)).foregroundStyle(tint)
        }
        .padding(.horizontal, 10).padding(.vertical, 1)
        .overlay(Capsule().strokeBorder(status == .ready || status == .inProgress ? tint.opacity(0.4) : Theme.lineStrong))
        .fixedSize()
    }
}
