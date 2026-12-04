import SqueakMacCore
import SwiftUI

// The Room as a channel (Room v3): the side inset, the one centred column (the chat's content width), the composer's hint line and
// the loading composer shell. There is no header and no tabs. Every metric and word is `RoomChannel`; this only places them.

// MARK: Side inset

extension EnvironmentValues {
    /// The channel's side inset (24, or 20 in a narrow pane): the header, the rows' text, the dividers and the composer share it.
    @Entry var roomSideInset: CGFloat = CGFloat(RoomChannel.wideInset)
    /// The Room pane's width beside the sidebar and any open rail (0 until measured): the column shrinks with it (`ContentColumn`).
    @Entry var roomPaneWidth: CGFloat = 0
}

private struct RoomSideInsets: ViewModifier {
    var leading: CGFloat = 0
    @Environment(\.roomSideInset) private var inset
    func body(content: Content) -> some View {
        content.padding(.leading, inset + leading).padding(.trailing, inset)
    }
}

private struct RoomColumn: ViewModifier {
    let padded: Bool
    @Environment(\.roomSideInset) private var inset
    @Environment(\.roomPaneWidth) private var paneWidth
    func body(content: Content) -> some View {
        content
            .padding(.horizontal, padded ? inset : 0)
            .frame(maxWidth: CGFloat(RoomChannel.columnMax(sideInset: Double(inset), paneWidth: Double(paneWidth))))
            .frame(maxWidth: .infinity)
    }
}

extension View {
    /// Side padding of the channel: the same left and right inset everywhere.
    func roomSideInsets() -> some View { modifier(RoomSideInsets()) }
    /// Anything drawn under a name outside a row (a Task, a system line): starts in the text column, from the channel's inset.
    func roomCardInsets() -> some View { modifier(RoomSideInsets(leading: CGFloat(RoomRowPlan.textInset))) }
    /// The feed and the composer share one centred column: the chat's content width plus the side inset on each side. Rows pad
    /// themselves by the inset, so this only caps and centres; `padded` adds the inset for things that do not (the composer).
    func roomColumn(padded: Bool = false) -> some View { modifier(RoomColumn(padded: padded)) }
}

// MARK: Composer hint and loading shell

/// Under the composer: where messages go (left) and the send keys (right).
struct RoomComposerHint: View {
    var loading = false
    /// The Pond's Duck names, in its own order (the hint names the first two).
    var duckNames: [String] = []

    var body: some View {
        let line = loading ? RoomChannel.loadingHint : RoomChannel.hint(duckNames: duckNames)
        HStack {
            Text(verbatim: line)
            Spacer(minLength: 8)
            Text(verbatim: RoomChannel.sendKeys)
        }
        .font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
        .padding(.top, 6)
        .accessibilityElement(children: .ignore).accessibilityLabel(line)
    }
}

/// The composer while the room is read: the same geometry, a "Connecting" line and a disabled Send. Nothing in it takes input.
struct RoomLoadingComposer: View {
    let name: String

    var body: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Text(verbatim: RoomChannel.connectingPlaceholder(name: name)).font(.system(size: 14)).foregroundStyle(Theme.subtle)
                    .padding(.horizontal, 15).padding(.top, 14).frame(maxWidth: .infinity, minHeight: 56, alignment: .topLeading)
                HStack {
                    Text(verbatim: RoomChannel.everyone).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.muted)
                    Spacer()
                    DuckSendDisc(enabled: false)
                }
                .frame(height: ComposerCardMetrics.toolbarHeight).padding(.horizontal, 14).padding(.bottom, 6)
            }
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: CGFloat(RoomChannel.composerRadius), style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: CGFloat(RoomChannel.composerRadius), style: .continuous).strokeBorder(Theme.lineStrong.opacity(0.8)))
            RoomComposerHint(loading: true)
        }
        .roomColumn(padded: true).padding(.top, 10).padding(.bottom, 14)
        .accessibilityElement(children: .contain).accessibilityHidden(false).disabled(true)
    }
}

private enum ComposerCardMetrics { static let toolbarHeight: CGFloat = 36 }
