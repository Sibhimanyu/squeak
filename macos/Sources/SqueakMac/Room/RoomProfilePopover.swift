import SqueakMacCore
import SwiftUI

// Room v3: a click on a person's avatar or name opens their profile (mock still 11). Everything it says comes from
// `RoomProfile.card`; this only draws it and wires Message and Mention to the Room's composer.

/// What the two buttons do. The Room supplies them (focus the composer; put "@Name " in it).
struct RoomProfileActions {
    var message: () -> Void = {}
    var mention: (String) -> Void = { _ in }
}

extension EnvironmentValues {
    @Entry var roomProfileActions = RoomProfileActions()
    /// Where a click on a Duck's avatar or name leads (`RoomProfile.duckClickTarget`); nil falls back to opening its chat.
    @Entry var roomDuckClick: ((PondOpenTarget) -> Void)?
    /// Reply on a Duck's message: opens that Duck's thread quoting the message (target, the post's id when it is one, its words).
    @Entry var roomDuckReply: ((PondOpenTarget, String?, String) -> Void)?
}

/// Wraps an avatar or a name: one press opens the person's profile in a popover beside it.
struct RoomProfileTrigger<Label: View>: View {
    let card: RoomProfile.Card
    var help: String?
    @ViewBuilder let label: () -> Label
    @State private var shown = false
    @Environment(\.roomProfileActions) private var actions

    var body: some View {
        Button { shown.toggle() } label: { label().contentShape(Rectangle()) }
            .buttonStyle(.squeakPlain)
            .help(help ?? "\(card.name)\u{2019}s profile")
            .accessibilityLabel("\(card.name)\u{2019}s profile").accessibilityAddTraits(.isButton)
            .squeakPopover(isPresented: $shown, arrowEdge: .bottom) {
                RoomProfilePopover(
                    card: card,
                    message: { shown = false; actions.message() },
                    mention: { shown = false; actions.mention(card.name) })
            }
    }
}

struct RoomProfilePopover: View {
    let card: RoomProfile.Card
    let message: () -> Void
    let mention: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 12) {
                PersonAvatar(name: card.name, size: 44, tintId: card.tintId)
                VStack(alignment: .leading, spacing: 2) {
                    Text(verbatim: card.name).font(.system(size: 15, weight: .semibold)).foregroundStyle(Theme.ink).lineLimit(1)
                    if let role = card.roleLine { Text(verbatim: role).font(.system(size: 12)).foregroundStyle(Theme.muted).lineLimit(1) }
                }
                Spacer(minLength: 0)
            }
            let lines = [card.localTime, card.presence, card.activity].compactMap { $0 }
            if !lines.isEmpty {
                Rectangle().fill(Theme.line).frame(height: 1).padding(.vertical, 12)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(lines, id: \.self) { Text(verbatim: $0).font(.system(size: 12)).foregroundStyle(Theme.ink).fixedSize(horizontal: false, vertical: true) }
                }
            }
            if let email = card.email {
                Text(verbatim: email).font(.system(size: 12)).foregroundStyle(Theme.subtle).lineLimit(1).truncationMode(.middle)
                    .padding(.top, lines.isEmpty ? 10 : 6).textSelection(.enabled)
            }
            if card.canMessage {
                HStack(spacing: 8) {
                    action("Message", message)
                    action("Mention in Room", mention)
                }
                .padding(.top, 14)
            }
        }
        .padding(16).frame(width: 260, alignment: .leading)
    }

    private func action(_ title: String, _ run: @escaping () -> Void) -> some View {
        Button(action: run) {
            Text(verbatim: title).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink)
                .padding(.horizontal, 12).frame(height: 28)
                .overlay(RoundedRectangle(cornerRadius: Radius.control, style: .continuous).strokeBorder(Theme.lineStrong.opacity(0.8)))
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).accessibilityLabel(title)
    }
}
