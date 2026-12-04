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
        // A Duck update is unboxed: a 2pt rule, an eyebrow with its status, the headline, the points, and the way to the full text.
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                RoomCardStatusMark(status: card.status)
                Text(verbatim: "Duck update \u{00B7} \(card.status.words)").font(.system(size: 12)).foregroundStyle(Theme.muted)
            }
            .padding(.bottom, 3)
            Text(verbatim: card.headline).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
                .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
            if !card.points.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(card.points.enumerated()), id: \.offset) { _, point in
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(verbatim: "\u{00B7}").foregroundStyle(Theme.subtle)
                            Text(verbatim: point).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                        }
                        .font(.system(size: 13)).lineSpacing(4)
                    }
                }
                .padding(.vertical, 4)
            }
            if let forYou = card.forYou {
                (Text("For you: ").fontWeight(.semibold) + Text(verbatim: forYou))
                    .font(.system(size: 13)).foregroundStyle(Theme.ink).lineSpacing(3)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 4)
            }
            if let details {
                Button { showDetails = true } label: {
                    HStack(spacing: 3) {
                        Text("View full update").font(.system(size: 12, weight: .medium))
                        Image(systemName: "arrow.up.right").font(.system(size: 9, weight: .semibold))
                    }
                    .foregroundStyle(Theme.ink).frame(minHeight: 22).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .padding(.top, 4)
                .popover(isPresented: $showDetails, arrowEdge: .bottom) {
                    ScrollView {
                        MessageText(markdown: details, style: .reading).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(16)
                    }
                    .frame(width: 520).frame(maxHeight: 420)
                }
            }
        }
        .padding(.leading, 12).padding(.vertical, 2)
        .overlay(alignment: .leading) { Rectangle().fill(Theme.lineStrong).frame(width: CGFloat(RoomChannel.updateRule)) }
        .frame(maxWidth: CGFloat(RoomRowPlan.updateWidth), alignment: .leading)
        .padding(.top, 7)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(card.plain)
    }
}

/// The status glyph in the update's eyebrow: a check when done or ready, a warning triangle when it waits on you, else a quiet dot.
private struct RoomCardStatusMark: View {
    let status: RoomCardStatus

    var body: some View {
        if status.waitsOnYou { Lucide(.triangleAlert, size: 13, color: Theme.warning) }
        else if status == .done || status == .ready { Lucide(.circleCheck, size: 13, color: Theme.muted) }
        else { Lucide(.circle, size: 13, color: Theme.subtle) }
    }
}
