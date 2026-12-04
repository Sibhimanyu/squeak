import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The Room's right rail: People (members, presence, invite) and Shelf (what the Pond's Ducks made). Needs you and the Ducks
// live in the feed and the sidebar. Pond settings (colour, invites) live in the header's "Pond settings\u{2026}" sheet.

/// The Room's rail: one column, the sections in `RoomRailSections` order, so nothing moves with the page.
struct RoomInspector: View {
    @Environment(PondsModel.self) private var pondsModel
    let key: String
    let room: PondRoomModel
    /// A click on a Shelf item: scroll to and flash the card it came from (wired by the Room; a no-op until it is).
    var openCard: (String) -> Void = { _ in }
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var ponds
    private var pond: PondSummary? { ponds.pond(key: key) }
    private var detail: PondDetail? { ponds.detail(key: key) }
    private var chrome: PondChrome { pondsModel.chrome(key: key) }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 28) {
                ForEach(RoomRailSections.sections, id: \.self) { section in
                    switch section {
                    case .people: flock
                    case .shelf: ShelfSection(items: room.feed.shelf, openCard: openCard)
                    }
                }
            }
            .padding(.horizontal, Space.xl).padding(.vertical, Space.xl)
        }
    }

    private func label(_ t: String, _ n: Int) -> some View {
        Text(verbatim: "\(t) \u{00B7} \(n)").font(.system(size: 12)).foregroundStyle(Theme.subtle).padding(.horizontal, 6)
            .accessibilityAddTraits(.isHeader)
    }

    /// People: the pond's members with role, presence and, for those who may, role changes and removal.
    private var flock: some View {
        let count = detail?.members.count ?? 1
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                label("People", count)
                Spacer()
                if chrome.can.allows(.invite), let pond {
                    Button("Invite") { ponds.startInvite(pondId: pond.id, account: model.account) }
                        .buttonStyle(SecondaryButtonStyle()).controlSize(.small)
                        .disabled(!ponds.freshness(pond).canWrite)
                        .help(ponds.freshness(pond).writesDisabledReason ?? "Invite someone to this pond")
                }
            }
            PondFlockSection(key: key, dashboard: true, showsHeading: false)
        }
    }
}

/// Shelf: what the Pond's Ducks made, newest first. A click goes to its card; a pull request or release also has Open.
private struct ShelfSection: View {
    let items: [ShelfItem]
    let openCard: (String) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(verbatim: RoomShelf.header(items.count)).font(.system(size: 12)).foregroundStyle(Theme.subtle).padding(.horizontal, 6)
                .accessibilityAddTraits(.isHeader)
            if items.isEmpty {
                Text(verbatim: RoomShelf.emptyLine).font(.system(size: 12)).foregroundStyle(Theme.muted).padding(.horizontal, 6)
            }
            ForEach(items) { item in ShelfRow(item: item, openCard: openCard) }
        }
    }
}

private struct ShelfRow: View {
    let item: ShelfItem
    let openCard: (String) -> Void
    @State private var hover = false

    var body: some View {
        HStack(spacing: 0) {
            Button { openCard(item.cardId) } label: {
                HStack(spacing: 11) {
                    thumb
                    VStack(alignment: .leading, spacing: 1) {
                        Text(verbatim: item.title).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                        Text(verbatim: item.kind.label).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .accessibilityLabel("\(item.kind.label), \(item.title)").accessibilityHint("Goes to its card")
            if let url = item.openURL, hover {
                Button { NSWorkspace.shared.open(url) } label: {
                    Text("Open").font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink).padding(.horizontal, 7).frame(height: 22)
                        .background(Theme.selectedStrong, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous)).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).accessibilityLabel("Open \(item.title)")
            }
        }
        .padding(.horizontal, 6).padding(.vertical, 7)
        .background(hover ? Theme.selected : .clear, in: RoundedRectangle(cornerRadius: Radius.control, style: .continuous))
        .onHover { hover = $0 }
        .contextMenu {
            Button("Go to card") { openCard(item.cardId) }
            if let url = item.openURL { Button("Open") { NSWorkspace.shared.open(url) } }
        }
    }

    /// A served thumbnail when it is a web URL; otherwise the kind's icon on a quiet tile.
    @ViewBuilder private var thumb: some View {
        let icon = Lucide(LucideName(rawValue: item.kind.iconName) ?? .image, size: 14, color: Theme.muted)
        ZStack {
            Theme.selected
            if let t = item.thumb, let url = URL(string: t), url.scheme == "https" || url.scheme == "http" {
                AsyncImage(url: url) { phase in
                    if let image = phase.image { image.resizable().scaledToFill() } else { icon }
                }
            } else { icon }
        }
        .frame(width: 34, height: 34)
        .clipShape(RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
        .accessibilityHidden(true)
    }
}

/// The right zone while a pond page shows: the always-there tab strip (Pond pinned first), then the selected tab.
struct RoomRightColumn: View {
    let projectId: String
    let key: String
    let width: CGFloat

    var body: some View { PondInspectorZone(projectId: projectId, key: key, width: width) }
}
