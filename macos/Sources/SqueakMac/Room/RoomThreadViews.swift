import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// Slice 19.5 (DESIGN.md 8.12, "Threads and reactions"): the "N replies" line under a message, the reaction chips and picker, and
// the thread side panel. Every decision (whether any of it shows, the words, the order, the panel's width) is `RoomThreads`; this
// only places it. All of it is gated by `RoomThreadContext.enabled`: off, none of these views draws anything.

/// What the rows and the panel need from the Room: whether replies and reactions show, who "you" are as a reactor, how to name an
/// actor and a thread, and the three things a person can do (open a thread, react, close).
struct RoomThreadContext {
    var enabled = false
    /// The panel's own rows: no "N replies" line on the first post, no second panel.
    var inPanel = false
    /// Your actor id in a reaction ("owner" on the Owner's Mac).
    var me = "owner"
    var canReact = false
    var name: (String) -> String = { _ in "Someone" }
    var summary: (String, Int) -> String? = { _, _ in nil }
    /// Time of a message's newest live reply (ms), for "Last reply 5:25 PM".
    var lastReply: (String) -> Int64? = { _ in nil }
    /// The session of the first Duck that replied (its small avatar leads the replies line); nil when no Duck did.
    var replier: (String) -> String? = { _ in nil }
    var open: (String) -> Void = { _ in }
    var react: (String, String) -> Void = { _, _ in }
}

extension EnvironmentValues {
    @Entry var roomThreadContext = RoomThreadContext()
}

// MARK: The replies line

/// "3 replies · Upma, Asha": one quiet line under a message that opens its thread. Nothing when the message has no replies.
struct RoomRepliesLine: View {
    let postId: String
    var hostCount = 0
    @Environment(\.roomThreadContext) private var ctx
    @State private var hover = false

    var body: some View {
        if ctx.enabled, !ctx.inPanel, let line = ctx.summary(postId, hostCount) {
            let parts = line.components(separatedBy: " \u{00B7} ")
            let last = ctx.lastReply(postId).map { "Last reply \(RoomRipples.clock($0))" }
            // The approved mock (still 06): the replying Duck's small avatar, "2 replies" in `info`, then "\u{00B7} Hazel".
            Button { ctx.open(postId) } label: {
                HStack(spacing: 6) {
                    if let sid = ctx.replier(postId) { DuckAvatar(sessionId: sid, size: 16).accessibilityHidden(true) }
                    else { Lucide(.messageSquare, size: 13, color: Theme.muted).accessibilityHidden(true) }
                    Text(verbatim: parts[0]).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.info)
                    if parts.count > 1 { Text(verbatim: "\u{00B7} " + parts.dropFirst().joined(separator: " \u{00B7} ")).font(.system(size: 12)).foregroundStyle(Theme.muted) }
                    else if let last { Text(verbatim: last).font(.system(size: 12)).foregroundStyle(Theme.muted) }
                }
                .padding(.leading, 4).padding(.trailing, 8).frame(height: 22)
                .background(hover ? Theme.selected : Color.clear, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
                .contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).onHover { hover = $0 }
            .padding(.top, 4)
            .accessibilityLabel(RoomThreads.summaryLabel(line))
        }
    }
}

// MARK: Reactions

/// The chips under a message: emoji and count, yours outlined, a press toggles yours; then a small add button for the picker.
struct RoomReactionChips: View {
    let postId: String
    let reactions: [String: [String]]
    @Environment(\.roomThreadContext) private var ctx
    @State private var picking = false

    var body: some View {
        let chips = RoomThreads.chips(reactions, me: ctx.me, name: ctx.name)
        if ctx.enabled, !chips.isEmpty {
            FlowChips(items: chips.map(\.emoji)) { emoji in
                if let chip = chips.first(where: { $0.emoji == emoji }) { chipView(chip) }
            }
            .padding(.top, 6)
            .accessibilityElement(children: .contain)
        }
    }

    private func chipView(_ chip: RoomThreads.Chip) -> some View {
        Button { ctx.react(postId, chip.emoji) } label: {
            HStack(spacing: 5) {
                Text(verbatim: chip.emoji).font(.system(size: 14))
                Text(verbatim: "\(chip.count)").font(.system(size: 12, weight: .medium)).monospacedDigit()
            }
            .foregroundStyle(chip.mine ? Theme.info : Theme.muted)
            .padding(.horizontal, 8).frame(height: 24)
            .background(Theme.selected, in: Capsule())
            .overlay(Capsule().strokeBorder(chip.mine ? Theme.info : Theme.line))
            .contentShape(Capsule())
        }
        .buttonStyle(.squeakPlain)
        .disabled(!ctx.canReact)
        .help(chip.who)
        .accessibilityLabel(chip.who)
        .accessibilityHint(ctx.canReact ? chip.hint : "")
        .accessibilityAddTraits(chip.mine ? .isSelected : [])
    }
}

/// The picker the pill's React opens: the six quick emoji in a row, then a small grid of more. Plain buttons, no text field, so it
/// never takes the keyboard from the composer.
struct RoomEmojiPicker: View {
    let pick: (String) -> Void
    private let columns = Array(repeating: GridItem(.fixed(30), spacing: 2), count: 10)

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 2) { ForEach(RoomThreads.quick, id: \.self) { button($0) } }
            Rectangle().fill(Theme.line).frame(height: 1)
            LazyVGrid(columns: columns, spacing: 2) { ForEach(RoomThreads.more, id: \.self) { button($0) } }
        }
        .padding(10)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Pick a reaction")
    }

    private func button(_ emoji: String) -> some View {
        EmojiButton(emoji: emoji, pick: pick)
    }
}

private struct EmojiButton: View {
    let emoji: String
    let pick: (String) -> Void
    @State private var hover = false

    var body: some View {
        Button { pick(emoji) } label: {
            Text(verbatim: emoji).font(.system(size: 18)).frame(width: 30, height: 30)
                .background(hover ? Theme.selectedStrong : Color.clear, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
                .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).onHover { hover = $0 }
        .accessibilityLabel(RoomThreads.reactActionName(emoji))
    }
}

// MARK: The thread side panel

/// The thread beside the feed: the first post at the top, the replies in order, a reply box. One thread at a time; Esc or the
/// close button closes it. It reads the Room's own rows (`RoomItemView`), so a reply looks exactly like a message.
struct RoomThreadPanel: View {
    @Environment(PondsModel.self) private var pondsModel
    @Environment(AppModel.self) private var model
    let room: PondRoomModel
    let root: String
    let key: String?
    let member: Bool
    let openTarget: (PondOpenTarget) -> Void
    let open: (String) -> Void
    @State private var ledger = RoomFadeLedger()
    @FocusState private var typing: Bool

    private var draft: Binding<String> {
        Binding(get: { room.threadDrafts[root] ?? "" }, set: { room.threadDrafts[root] = $0 })
    }

    var body: some View {
        let thread = RoomThreads.thread(root: root, held: room.feed.rows.map(\.post), fetched: room.fetchedThreads[root] ?? [])
        let sub = RoomThreads.panelFeed(parent: thread.parent, replies: thread.replies, threads: room.feed.threads)
        let selfId = member ? key.flatMap { pondsModel.detail(key: $0)?.me.id } : nil
        let items = RoomMessages.build(feed: sub, owner: pondsModel.myName, memberView: member, selfId: selfId, canMakeMemberTask: false)
            .filter { if case .day = $0 { return false } else { return true } }
        VStack(spacing: 0) {
            header(count: thread.replies.count)
            Rectangle().fill(Theme.line).frame(height: 1)
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(items.enumerated()), id: \.element.id) { i, item in
                        RoomItemView(
                            item: item, ducks: room.feed.threads, ledger: ledger, open: open, openTarget: openTarget, answer: { _, _ in nil },
                            retry: { _ in }, makeJob: { _ in }, reply: nil, act: { _, _, _ in }, comment: { _, _ in })
                        if i == 0, thread.parent != nil, !thread.replies.isEmpty { RoomDaySeparator(label: RoomThreads.dividerLabel(count: thread.replies.count)) }
                    }
                }
                .padding(.horizontal, 14).padding(.vertical, 12)
            }
            .defaultScrollAnchor(.bottom)
            .scrollIndicators(.hidden)
            composer
        }
        .frame(maxHeight: .infinity)
        .background(Theme.bg)
        .environment(\.roomThreadContext, RoomThreadContext(
            enabled: true, inPanel: true, me: member ? (selfId ?? "") : "owner", canReact: !member,
            name: { RoomThreads.actorName($0, me: member ? (selfId ?? "") : "owner", ducks: room.feed.threads, people: people) },
            react: { id, e in Task { await room.react(postId: id, emoji: e, host: model.nativeHost) } }))
        .onExitCommand { room.closeThread() }
        .accessibilityElement(children: .contain)
        .accessibilityLabel(RoomThreads.panelTitle)
    }

    private var people: [String: String] {
        let members = key.flatMap { pondsModel.detail(key: $0)?.members } ?? []
        return Dictionary(members.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
    }

    private func header(count: Int) -> some View {
        HStack(spacing: 6) {
            Text(verbatim: RoomThreads.panelTitle).font(.system(size: 14, weight: .semibold)).foregroundStyle(Theme.ink)
            if count > 0 { Text(verbatim: RoomThreads.dividerLabel(count: count)).font(.system(size: 12)).foregroundStyle(Theme.muted) }
            Spacer(minLength: 0)
            Button { room.closeThread() } label: {
                Lucide(.x, size: 14, color: Theme.muted).frame(width: 28, height: 28).contentShape(Rectangle())
            }
            .buttonStyle(.squeakPlain).help(RoomThreads.closeLabel).accessibilityLabel(RoomThreads.closeLabel)
        }
        .padding(.leading, 18).padding(.trailing, 10).frame(height: 47)
    }

    @ViewBuilder private var composer: some View {
        let route = RoomThreads.replyRoute(rootIsCard: room.isCard(root), member: member)
        VStack(alignment: .leading, spacing: 6) {
            if route == .none {
                Text(verbatim: RoomThreads.memberReplyLine).font(.system(size: 12)).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
            } else {
                HStack(alignment: .bottom, spacing: 6) {
                    TextField(RoomThreads.composerPlaceholder, text: draft, axis: .vertical)
                        .textFieldStyle(.plain).font(.system(size: 14)).lineLimit(1...5).focused($typing)
                        .onSubmit(send)
                        .padding(.vertical, 8)
                    Button(action: send) {
                        Lucide(.arrowUp, size: 14, color: canSend ? Theme.primaryText : Theme.muted)
                            .frame(width: 28, height: 28)
                            .background(canSend ? Theme.primaryFill : Theme.selected, in: Circle())
                    }
                    .buttonStyle(.squeakPlain).disabled(!canSend).padding(.bottom, 4)
                    .accessibilityLabel("Send reply")
                }
                .padding(.leading, 12).padding(.trailing, 6)
                .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: Radius.card, style: .continuous).strokeBorder(Theme.line))
            }
            if let e = room.threadError { Text(verbatim: e).font(.system(size: 12)).foregroundStyle(Theme.negative) }
        }
        .padding(.horizontal, 14).padding(.bottom, 14).padding(.top, 6)
    }

    private var canSend: Bool {
        !room.threadSending && RoomPostRules.accepts(text: draft.wrappedValue, attachmentCount: 0, member: member)
    }

    private func send() {
        guard canSend else { return }
        let text = draft.wrappedValue
        Task { await room.sendReply(root: root, text: text, host: model.nativeHost) }
    }
}

/// An emoji popover anchored to the hover pill's React button. The pill stays up while it is open (`RoomRow`).
extension View {
    func roomEmojiPopover(isPresented: Binding<Bool>, pick: @escaping (String) -> Void) -> some View {
        popover(isPresented: isPresented, arrowEdge: .bottom) { RoomEmojiPicker(pick: { e in isPresented.wrappedValue = false; pick(e) }) }
    }
}
