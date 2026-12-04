import SqueakMacCore
import SwiftUI

// The Room as a channel (mock docs/mocks/2026-12-04/room-channel): the header, the Messages / Threads tabs, the Threads list, the
// composer's hint line and the loading composer shell. Every metric and word is `RoomChannel`; this only places them.

// MARK: Side inset

extension EnvironmentValues {
    /// The channel's side inset (24, or 20 in a narrow pane): the header, the rows' text, the dividers and the composer share it.
    @Entry var roomSideInset: CGFloat = CGFloat(RoomChannel.wideInset)
}

private struct RoomSideInsets: ViewModifier {
    var leading: CGFloat = 0
    @Environment(\.roomSideInset) private var inset
    func body(content: Content) -> some View {
        content.padding(.leading, inset + leading).padding(.trailing, inset)
    }
}

extension View {
    /// Side padding of the channel: the same left and right inset everywhere.
    func roomSideInsets() -> some View { modifier(RoomSideInsets()) }
    /// Anything drawn under a name outside a row (a Task, a system line): starts in the text column, from the channel's inset.
    func roomCardInsets() -> some View { modifier(RoomSideInsets(leading: CGFloat(RoomRowPlan.textInset))) }
}

// MARK: Header

/// "# name", the people in the room and Search. The channel's description line has no data behind it, so none is drawn.
struct RoomChannelHeader: View {
    let name: String
    let members: [String]
    let search: () -> Void
    @Environment(\.roomSideInset) private var inset

    var body: some View {
        HStack(spacing: 12) {
            Text(verbatim: "#").font(.system(size: 22, weight: .regular)).foregroundStyle(Theme.subtle).accessibilityHidden(true)
            Text(verbatim: RoomChannel.slug(name)).font(.system(size: 16, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            if let line = RoomChannel.memberLine(count: members.count) {
                HStack(spacing: 8) {
                    HStack(spacing: -6) {
                        ForEach(Array(RoomChannel.headerAvatars(names: members).enumerated()), id: \.offset) { _, n in
                            PersonAvatar(name: n, size: 22).overlay(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous).strokeBorder(Theme.bg, lineWidth: 2))
                        }
                    }
                    Text(verbatim: line).font(.system(size: 12)).foregroundStyle(Theme.muted)
                }
                .accessibilityElement(children: .combine)
            }
            Button(action: search) {
                HStack(spacing: 6) {
                    Image(systemName: "magnifyingglass").font(.system(size: 12))
                    Text(verbatim: RoomChannel.search).font(.system(size: 12))
                    Text(verbatim: "\u{2318}F").font(.system(size: 12)).foregroundStyle(Theme.subtle)
                }
                .foregroundStyle(Theme.muted)
                .padding(.horizontal, 10).frame(height: 28)
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong.opacity(0.6)))
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help("Search this room (\u{2318}F)").accessibilityLabel("Search the room")
        }
        .padding(.horizontal, inset)
        .frame(height: CGFloat(RoomChannel.headerHeight))
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }
}

// MARK: Tabs

struct RoomChannelTabs: View {
    let tabs: [RoomChannel.TabItem]
    @Binding var selection: RoomChannel.Tab
    @Environment(\.roomSideInset) private var inset

    var body: some View {
        HStack(spacing: 20) {
            ForEach(tabs, id: \.tab) { item in
                let on = item.tab == selection
                Button { selection = item.tab } label: {
                    HStack(spacing: 6) {
                        Text(verbatim: item.label).font(.system(size: 13, weight: on ? .semibold : .regular))
                        if let n = item.count { Text(verbatim: "\(n)").font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.muted) }
                    }
                    .foregroundStyle(on ? Theme.ink : Theme.muted)
                    .frame(maxHeight: .infinity)
                    .overlay(alignment: .bottom) { Rectangle().fill(on ? Theme.ink : Color.clear).frame(height: 2) }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityAddTraits(on ? .isSelected : [])
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, inset)
        .frame(height: CGFloat(RoomChannel.tabsHeight))
        .overlay(alignment: .bottom) { Rectangle().fill(Theme.line).frame(height: 1) }
    }
}

// MARK: Threads tab

/// Every message that has replies, newest reply first; a press opens its thread in the side panel.
struct RoomThreadsList: View {
    let summaries: [RoomChannel.ThreadSummary]
    let posts: [RoomPost]
    let name: (RoomPost) -> String
    let open: (String) -> Void

    var body: some View {
        let byId = Dictionary(posts.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        ScrollView {
            if summaries.isEmpty {
                Text(verbatim: RoomChannel.noThreads).font(.system(size: 13)).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity).padding(.top, 48)
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(summaries) { s in
                        RoomThreadsRow(summary: s, root: byId[s.rootId], name: name, open: open)
                    }
                }
                .padding(.vertical, 8)
            }
        }
        .scrollIndicators(.hidden)
    }
}

private struct RoomThreadsRow: View {
    let summary: RoomChannel.ThreadSummary
    let root: RoomPost?
    let name: (RoomPost) -> String
    let open: (String) -> Void
    @State private var hover = false
    @Environment(\.roomSideInset) private var inset

    var body: some View {
        let line = RoomChannel.replyLine(count: summary.replies, lastAt: summary.lastAt > 0 ? summary.lastAt : nil, clock: { RoomRipples.clock($0) })
        Button { open(summary.rootId) } label: {
            VStack(alignment: .leading, spacing: 3) {
                if let root {
                    HStack(spacing: 8) {
                        Text(verbatim: name(root)).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
                        Text(verbatim: RoomRipples.clock(root.at)).font(.system(size: 12)).monospacedDigit().foregroundStyle(Theme.subtle)
                    }
                    Text(verbatim: RoomChannel.excerpt(root.text)).font(.system(size: 14)).foregroundStyle(Theme.ink).lineLimit(2)
                } else {
                    Text(verbatim: "Earlier message").font(.system(size: 14)).foregroundStyle(Theme.muted)
                }
                HStack(spacing: 8) {
                    Text(verbatim: line.count).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.info)
                    if let last = line.last { Text(verbatim: last).font(.system(size: 12)).foregroundStyle(Theme.muted) }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, inset).padding(.vertical, 10)
            .background(hover ? Theme.selected : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).onHover { hover = $0 }
        .accessibilityLabel(RoomThreads.summaryLabel(line.count))
    }
}

// MARK: Composer hint and loading shell

/// Under the composer: where messages go (left) and the send keys (right).
struct RoomComposerHint: View {
    var loading = false

    var body: some View {
        HStack {
            Text(verbatim: loading ? RoomChannel.loadingHint : RoomChannel.hint)
            Spacer(minLength: 8)
            Text(verbatim: RoomChannel.sendKeys)
        }
        .font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1)
        .padding(.top, 6)
        .accessibilityElement(children: .ignore).accessibilityLabel(loading ? RoomChannel.loadingHint : RoomChannel.hint)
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
        .roomSideInsets().padding(.top, 10).padding(.bottom, 14)
        .accessibilityElement(children: .contain).accessibilityHidden(false).disabled(true)
    }
}

private enum ComposerCardMetrics { static let toolbarHeight: CGFloat = 36 }
