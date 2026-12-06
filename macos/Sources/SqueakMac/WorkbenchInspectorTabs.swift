import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// DESIGN.md §8.10, the inspector's Review tab: the comments waiting to go to the chat, given the place a workspace's tools sit in.

/// Review: the diff comments waiting to be sent, as a list, with Send to chat. Comments are added from a line in Changes.
struct ReviewTab: View {
    let session: HostSession
    @Environment(AppModel.self) private var model

    var body: some View {
        let store = model.changesStore(for: session.key.hostSessionId)
        if store.tray.isEmpty {
            VStack(alignment: .leading, spacing: Space.s) {
                Text("No review comments yet.").font(Typo.heading).foregroundStyle(Theme.ink)
                Text("Click the + beside a line in Changes to note something for the agent. They wait here until you send them as one message.")
                    .font(Typo.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading).padding(Space.m)
            Spacer(minLength: 0)
        } else {
            CommentTray(store: store, session: session, startsOpen: true)
            Spacer(minLength: 0)
        }
    }
}

// MARK: Rules, in the chat's header

/// A Squeak chat's allow rules (what "Allow for this chat" keeps), each removable, in a popover from a shield in the
/// header. Hidden for any other chat and when the host has no rules route (an older service answers 404).
struct ChatRulesButton: View {
    let session: HostSession
    /// The new layout shows it only when there is a rule to see or remove (the empty list serves no flow).
    var hidesWhenEmpty = false
    @Environment(AppModel.self) private var model
    @State private var open = false

    var body: some View {
        if session.source == .squeak, let chat = model.chat(session.key), let rules = chat.rules, !(hidesWhenEmpty && rules.isEmpty) {
            Button { open.toggle() } label: {
                HStack(spacing: 4) {
                    Lucide(.shield, size: 14, color: rules.isEmpty ? Theme.muted : Theme.ink)
                    if !rules.isEmpty { Text("\(rules.count)").font(Typo.meta).monospacedDigit().foregroundStyle(Theme.muted) }
                }
                .frame(minWidth: 28, minHeight: 28).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain)
            .help("What this chat is allowed to do without asking")
            .accessibilityLabel("Rules for this chat, \(rules.count)")
            .squeakPopover(isPresented: $open, arrowEdge: .bottom) { popover(rules) }
        }
    }

    private func popover(_ rules: [NativeRule]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Rules").font(Typo.heading).foregroundStyle(Theme.ink)
            if rules.isEmpty {
                Text("None. Allow for this chat on an approval adds one.").font(Typo.body).foregroundStyle(Theme.muted)
            }
            ForEach(rules) { rule in
                HStack(spacing: 8) {
                    Text(verbatim: rule.text).font(Typo.code).foregroundStyle(Theme.ink).lineLimit(2).truncationMode(.middle)
                    Spacer(minLength: 4)
                    Button { model.nativeRemoveRule(session, rule) } label: {
                        Lucide(.x, size: 12, color: Theme.muted).frame(width: 22, height: 22).contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain).help("Remove this rule").accessibilityLabel("Remove rule \(rule.text)")
                }
                .padding(.horizontal, 10).padding(.vertical, 5)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.control))
                .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
            }
            if let note = model.chat(session.key)?.rulesNote { Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.muted) }
        }
        .frame(width: 320, alignment: .leading).padding(Space.m)
    }
}
