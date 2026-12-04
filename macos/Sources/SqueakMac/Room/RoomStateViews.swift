import SqueakIcons
import SqueakMacCore
import SwiftUI

// What the Room draws while it loads, fails, is empty, or pages (DESIGN.md §8.7; mock 2026-11-30 section 5). Drawing only:
// `RoomStates.decide` picks which one, `RoomCopy` holds every sentence.

/// Rows of an avatar circle and text bars. They pulse unless Reduce Motion is on, then they hold still.
struct RoomSkeletonView: View {
    let reduceMotion: Bool
    @State private var bright = false
    @Environment(\.roomSideInset) private var inset
    @Environment(\.roomPaneWidth) private var paneWidth
    /// Bars per row (the first is the name), as the mock.
    private static let rows: [[CGFloat]] = [[0.15, 0.9, 0.9], [0.1, 0.9], [0.17, 0.9, 0.9, 0.9], [0.12, 0.9], [0.14, 0.9, 0.9]]

    var body: some View {
        VStack(alignment: .leading, spacing: Space.m) {
            HStack(spacing: 8) {
                WorkingGlyph(slot: TideGlyph.Grid.mark.size.width, alignment: .leading, grid: .mark)
                Text(verbatim: RoomChannel.loadingLine).font(.system(size: 12)).foregroundStyle(Theme.muted)
            }
            .padding(.leading, CGFloat(RoomRowPlan.textInset)).padding(.bottom, 2)
            ForEach(Array(Self.rows.enumerated()), id: \.offset) { _, bars in
                HStack(alignment: .top, spacing: Space.m) {
                    RoundedRectangle(cornerRadius: CGFloat(RoomRowPlan.avatar) * 0.3, style: .continuous).fill(Theme.selected).frame(width: CGFloat(RoomRowPlan.avatar), height: CGFloat(RoomRowPlan.avatar))
                    GeometryReader { g in
                        VStack(alignment: .leading, spacing: Space.s) {
                            ForEach(Array(bars.enumerated()), id: \.offset) { i, w in
                                RoundedRectangle(cornerRadius: Radius.chip, style: .continuous).fill(Theme.selected)
                                    .frame(width: i == 0 ? 54 : g.size.width * w, height: 12)
                            }
                        }
                    }
                    .frame(height: CGFloat(bars.count) * 12 + CGFloat(bars.count - 1) * Space.s)
                }
            }
            Spacer(minLength: 0)
        }
        .opacity(reduceMotion ? 1 : (bright ? 1 : 0.55))
        .padding(.horizontal, inset).padding(.vertical, Space.m)
        .frame(maxWidth: CGFloat(RoomChannel.columnMax(sideInset: Double(inset), paneWidth: Double(paneWidth))), alignment: .leading)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .onAppear { if !reduceMotion { withAnimation(.linear(duration: 0.8).repeatForever(autoreverses: true)) { bright = true } } }
        .accessibilityElement(children: .ignore).accessibilityLabel("Loading the Room")
    }
}

struct RoomLoadFailedView: View {
    let retry: () -> Void

    var body: some View {
        VStack(spacing: Space.s) {
            Lucide(.circleAlert, size: 28, color: Theme.negative)
            Text(verbatim: RoomCopy.loadFailedTitle).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.ink)
            Text(verbatim: RoomCopy.loadFailedDetail).font(.system(size: 13)).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            Button(action: retry) {
                HStack(spacing: 6) {
                    Lucide(.refreshCw, size: 14, color: Theme.ink)
                    Text(verbatim: RoomCopy.tryAgain).font(.system(size: 13, weight: .medium)).foregroundStyle(Theme.ink)
                }
                .padding(.horizontal, Space.m).frame(height: 28)
                .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong))
            }
            .buttonStyle(.squeakPlain).padding(.top, Space.xs)
        }
        .frame(maxWidth: 340).padding(.horizontal, Space.xl)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .accessibilityElement(children: .contain)
    }
}

/// The first-run Room: the start of the channel, in the middle of the conversation.
struct RoomEmptyView: View {
    let name: String

    var body: some View {
        VStack(spacing: Space.s) {
            DuckMark(width: 72)
            Text(verbatim: RoomChannel.emptyTitle(name: name)).font(.system(size: 20, weight: .semibold)).foregroundStyle(Theme.ink)
                .multilineTextAlignment(.center).padding(.top, 8)
            Text(verbatim: RoomChannel.emptyBody).font(.system(size: 14)).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
            Text(verbatim: RoomChannel.emptyFirst).font(.system(size: 13)).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).padding(.top, 8)
        }
        .frame(maxWidth: 420).padding(.vertical, Space.xxl).frame(minHeight: 360)
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
    }
}

struct RoomOlderLoadingRow: View {
    let reduceMotion: Bool

    var body: some View {
        HStack(spacing: Space.s) {
            if reduceMotion {
                Lucide(.refreshCw, size: 14, color: Theme.muted)
            } else {
                ProgressView().controlSize(.small)
            }
            Text(verbatim: RoomCopy.loadingOlder).font(.system(size: 12)).foregroundStyle(Theme.muted)
        }
        .frame(maxWidth: .infinity).padding(.vertical, Space.s)
        .accessibilityElement(children: .combine)
    }
}

struct RoomOlderFailedRow: View {
    let retry: () -> Void

    var body: some View {
        HStack(spacing: 6) {
            Text(verbatim: RoomCopy.olderFailed).font(.system(size: 12)).foregroundStyle(Theme.muted)
            Button(action: retry) {
                Text(verbatim: RoomCopy.tryAgain).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink).underline()
            }
            .buttonStyle(.squeakPlain)
        }
        .frame(maxWidth: .infinity).padding(.vertical, Space.s)
    }
}
