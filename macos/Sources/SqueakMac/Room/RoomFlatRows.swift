import AppKit
import SqueakIcons
import SqueakMacCore
import SqueakMarkup
import SwiftUI

// DESIGN.md 8.12, the Room as flat rows (Slack or Cliq style; mock-up direction B): avatar, bold name, muted time, the text on
// the page with no box. A run by one sender sits under one name; a row lights up on hover with a small pill over its top-right corner; your own
// read "You" with a small "you" tag; every person has their own tint (`PersonTint`). Every number and word is decided in `RoomRowPlan`; this only places them.

/// One row of the Room. Layout never depends on hover: the highlight is a background, the bar an overlay, and the time of a
/// continuation row is always in its gutter (only its opacity changes), so a row never changes height or width as the pointer
/// passes.
struct RoomRow<Avatar: View, Header: View, Content: View>: View {
    /// The first row of a group carries the avatar and the name line; the rest of the run shows its text only.
    let first: Bool
    @ViewBuilder let avatar: () -> Avatar
    let at: Int64
    var actions: [RoomRowPlan.Action] = []
    var perform: (RoomRowPlan.Action) -> Void = { _ in }
    /// The ⋯ menu's "Open <Duck>" entry (nil: no ⋯); it runs `open`. Clicking the row itself opens nothing (18.5).
    var openLabel: String?
    var open: (() -> Void)?
    /// A click on the row's body opens the Duck's thread too (a Duck's message; `RoomRowPlan.click(.body, ...)`). Text selection by
    /// dragging is untouched: only a click that does not move is a tap.
    var bodyOpens = false
    /// 19.5: the picker's choice for the pill's React (nil: the row has no React). The picker is a popover on the pill.
    var react: ((String) -> Void)?
    /// The row's id and the feed's keyboard focus: a focused row shows the pill like hover does.
    var id: String = ""
    /// 19.7: the post mentions the person; the row rests on a quiet tint (`Theme.mentionRow`), hover and focus still win.
    var mentionsYou = false
    /// A still draws the row as if the pointer were on it (the pill and the highlight); nothing in the app sets it.
    var forceHover = false
    /// A request from the feed to focus a row (arrow keys); the row takes it when it is the one named.
    var focusRequest: Binding<String?> = .constant(nil)
    /// Arrow keys: move to the previous or next row; false when there is none (the key falls through).
    var step: (RoomRowPlan.Step) -> Bool = { _ in false }
    @ViewBuilder var header: () -> Header
    @ViewBuilder var content: () -> Content
    @State private var rowHover = false
    @State private var barHover = false
    @State private var copied = false
    @State private var picking = false
    @FocusState private var barFocus: Int?
    @FocusState private var rowFocus: Bool
    @Environment(\.roomSideInset) private var sideInset
    /// True when the row got focus from a click (the pointer was over it), not from Tab or the arrows. Such focus is released
    /// when the pointer leaves, so the focus border and pill never outlive the hover (`RoomRowPlan.releasesFocusOnExit`).
    @State private var focusedByPointer = false

    private var rowFocused: Bool { rowFocus }
    private var hover: Bool { rowHover || barHover || forceHover }
    private var showsPill: Bool { RoomRowPlan.pillVisible(hover: rowHover || barHover || picking || forceHover, rowFocused: rowFocused, barFocused: barFocus != nil) }
    private var hasPill: Bool { !actions.isEmpty || openLabel != nil }

    private var highlightShape: RoundedRectangle { RoundedRectangle(cornerRadius: CGFloat(RoomRowPlan.hoverRadius), style: .continuous) }
    private var highlightBleed: CGFloat { CGFloat(RoomRowPlan.hoverInset(sideInset: Double(sideInset))) }
    private func highlight(fill: Color) -> some View { highlightShape.fill(fill).padding(.horizontal, highlightBleed) }

    var body: some View {
        HStack(alignment: .top, spacing: CGFloat(RoomRowPlan.gutterGap)) {
            ZStack(alignment: .top) {
                if first { avatar() }
            }
            .frame(width: CGFloat(RoomRowPlan.avatar), alignment: .top)
            VStack(alignment: .leading, spacing: 1) {
                if first { header() }
                content()
            }
            .frame(maxWidth: CGFloat(RoomRowPlan.readingWidth), alignment: .leading)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, sideInset)
        .padding(.top, CGFloat(RoomRowPlan.padTop(first: first))).padding(.bottom, CGFloat(RoomRowPlan.padBottom(first: first)))
        // The highlight is a soft rounded shape hugging this message's own row (inset, radius 8; never a full-width box). It is a
        // background, so nothing moves when it shows.
        .background { highlight(fill: hover || rowFocused ? Theme.selected.opacity(RoomRowPlan.hoverStrength) : (mentionsYou ? Theme.mentionRow : Color.clear)) }
        .overlay { highlightShape.strokeBorder(Theme.lineStrong, lineWidth: 1.5).padding(.horizontal, highlightBleed).opacity(rowFocused ? 1 : 0).allowsHitTesting(false) }
        .contentShape(Rectangle())
        .simultaneousGesture(TapGesture().onEnded { if bodyOpens { open?() } })
        // Rows take keyboard focus (Tab, or the arrows within a run); Space and Return do nothing on one.
        .focusable().focused($rowFocus).focusEffectDisabled()
        .onChange(of: focusRequest.wrappedValue) { _, want in if want == id { focusedByPointer = false; rowFocus = true; focusRequest.wrappedValue = nil } }
        .onChange(of: rowFocus) { _, now in focusedByPointer = now && rowHover }
        .onKeyPress(.upArrow) { step(.up) ? .handled : .ignored }
        .onKeyPress(.downArrow) { step(.down) ? .handled : .ignored }
        .onKeyPress(.space) { RoomRowPlan.rowKeyActivates ? .ignored : .handled }
        .onKeyPress(.return) { RoomRowPlan.rowKeyActivates ? .ignored : .handled }
        // A continuation row's time sits in the avatar gutter, always laid out; only its opacity changes on hover.
        .overlay(alignment: .topLeading) {
            if !first {
                Text(verbatim: RoomRipples.clock(at)).font(.system(size: CGFloat(RoomRowPlan.gutterTimeSize))).monospacedDigit()
                    .foregroundStyle(Theme.subtle).opacity(RoomRowPlan.timeOpacity(first: first, hover: rowHover))
                    .frame(width: CGFloat(RoomRowPlan.avatar), alignment: .center).lineLimit(1).minimumScaleFactor(0.8)
                    .padding(.top, CGFloat(RoomRowPlan.gutterTimeTop)).padding(.leading, sideInset)
                    .accessibilityHidden(true).allowsHitTesting(false)
            }
        }
        // The actions pill floats over the row's top-right corner. It is an overlay with a fixed offset: it takes no layout, so no
        // row moves or resizes when it shows.
        .overlay(alignment: .topTrailing) {
            if hasPill {
                RoomHoverBar(actions: actions, openLabel: openLabel, copied: copied, focus: $barFocus, staticMore: forceHover, perform: { a in
                    if a == .copy { copied = true; Task { try? await Task.sleep(for: .seconds(1.2)); copied = false } }
                    if a == .react { picking = true; return }
                    perform(a)
                }, open: { open?() })
                .onHover { barHover = $0 }
                .roomEmojiPopover(isPresented: $picking) { e in react?(e) }
                // Esc inside the pill goes back to the row.
                .onKeyPress(.escape) {
                    guard barFocus != nil else { return .ignored }
                    barFocus = nil; rowFocus = true
                    return .handled
                }
                .opacity(RoomRowPlan.barOpacity(hover: showsPill, focusWithin: false))
                .allowsHitTesting(showsPill)
                .padding(.trailing, sideInset)
                .offset(y: CGFloat(RoomRowPlan.pillOffsetY))
            }
        }
        .onHover { inside in
            rowHover = inside
            if RoomRowPlan.releasesFocusOnExit(pointerInside: inside, rowFocused: rowFocus, focusedByPointer: focusedByPointer), barFocus == nil, !picking {
                rowFocus = false
            }
        }
        .zIndex(showsPill ? 1 : 0)
        .animation(Motion.quick, value: hover)
    }
}

/// The floating pill (the approved mock, still 07): Reply and Open thread, then ⋯ with the rest (React, Make task, Copy, Open <Duck>).
/// `surface-raised`, a `line-strong` hairline, radius 9, 12pt medium labels, a soft shadow (DESIGN.md 8.12).
struct RoomHoverBar: View {
    let actions: [RoomRowPlan.Action]
    var openLabel: String?
    let copied: Bool
    var focus: FocusState<Int?>.Binding
    /// A still draws the ⋯ as a plain glyph (a menu is a native view an offscreen render cannot draw).
    var staticMore = false
    let perform: (RoomRowPlan.Action) -> Void
    var open: () -> Void = {}

    private var divider: some View { Rectangle().fill(Theme.line).frame(width: 1, height: 14).padding(.horizontal, 1) }

    var body: some View {
        let pill = actions.filter(RoomRowPlan.inPill)
        let more = actions.filter { !RoomRowPlan.inPill($0) }
        HStack(spacing: 2) {
            ForEach(Array(pill.enumerated()), id: \.element) { i, a in
                if i > 0 { divider }
                RoomHoverButton(action: a, copied: copied && a == .copy, perform: perform).focused(focus, equals: i)
            }
            if !more.isEmpty || openLabel != nil {
                if !pill.isEmpty { divider }
                if staticMore {
                    Image(systemName: "ellipsis").font(.system(size: CGFloat(RoomRowPlan.glyphSize), weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(width: CGFloat(RoomRowPlan.barHeight), height: CGFloat(RoomRowPlan.barHeight))
                } else {
                Menu {
                    ForEach(more, id: \.self) { a in Button(a == .makeTask ? "Make task" : a.rawValue) { perform(a) } }
                    if let openLabel { Button(openLabel, action: open) }
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: CGFloat(RoomRowPlan.glyphSize), weight: .medium)).foregroundStyle(Theme.muted)
                        .frame(width: CGFloat(RoomRowPlan.barHeight), height: CGFloat(RoomRowPlan.barHeight)).contentShape(Rectangle())
                }
                .menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
                .focusable().focused(focus, equals: pill.count)
                .help("More").accessibilityLabel("More")
                }
            }
        }
        .padding(CGFloat(RoomRowPlan.pillPad))
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: CGFloat(RoomRowPlan.pillRadius), style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: CGFloat(RoomRowPlan.pillRadius), style: .continuous).strokeBorder(Theme.lineStrong, lineWidth: 1))
        .shadow(color: .black.opacity(0.18), radius: 6, y: 2)
        .fixedSize()
        .accessibilityElement(children: .contain)
    }
}

private struct RoomHoverButton: View {
    let action: RoomRowPlan.Action
    let copied: Bool
    let perform: (RoomRowPlan.Action) -> Void
    @State private var hover = false

    private var symbol: String {
        switch action {
        case .reply: "arrowshape.turn.up.left"
        case .openThread: "bubble.left"
        case .react: "face.smiling"
        case .copy: copied ? "checkmark" : "doc.on.doc"
        case .makeTask: copied ? "checkmark" : "checkmark.circle"
        }
    }

    private var tip: String {
        copied ? "Copied" : (action == .makeTask ? "Make task: hand this message to a Duck as a Task" : action.rawValue)
    }

    var body: some View {
        Button { perform(action) } label: {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: CGFloat(RoomRowPlan.glyphSize), weight: .medium))
                Text(verbatim: copied ? "Copied" : action.rawValue).font(.system(size: CGFloat(RoomRowPlan.pillTextSize), weight: .medium))
            }
            .foregroundStyle(hover ? Theme.ink : Theme.muted)
            .padding(.horizontal, 6)
            .frame(height: CGFloat(RoomRowPlan.barHeight))
            .background(hover ? Theme.selectedStrong : Color.clear, in: RoundedRectangle(cornerRadius: Radius.chip, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain).onHover { hover = $0 }
        .focusable()
        .help(tip)
        .accessibilityLabel(action.rawValue)
    }
}

/// The words of a row, in full as Markdown (lists and code blocks laid out by the same reader the chat uses). An unusually long
/// one ends after about twelve lines with "Open in <name>'s chat" (a Duck's) or an inline "Show more" (a person's, which has no chat to
/// open; `RoomRowPlan.shown`). The cut is computed from the text (`RoomRowPlan.clip`),
/// never measured, so a row is the same height from its first draw.
struct RoomRowBody: View {
    let text: String
    var name: String = ""
    var muted = false
    var open: (() -> Void)?
    @State private var hover = false
    @State private var expanded = false
    @Environment(\.roomStaticText) private var staticText

    var body: some View {
        let clip = RoomRowPlan.shown(text, expanded: expanded)
        VStack(alignment: .leading, spacing: 6) {
            if staticText {
                Text(verbatim: clip.shown).font(.system(size: 14)).lineSpacing(4).foregroundStyle(muted ? Theme.muted : Theme.ink).frame(maxWidth: .infinity, alignment: .leading)
            } else {
                MessageText(markdown: clip.shown, style: muted ? Self.mutedStyle : .reading)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if clip.clipped, let open {
                Button(action: open) {
                    HStack(spacing: 4) {
                        Text(verbatim: RoomRowPlan.openLabel(name: name)).font(.system(size: 12, weight: .medium))
                        Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold))
                    }
                    .foregroundStyle(hover ? Theme.ink : Theme.muted).frame(minHeight: 22).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).onHover { hover = $0 }
                .accessibilityLabel(RoomRowPlan.openLabel(name: name))
            } else if RoomRowPlan.isLong(text.trimmingCharacters(in: .whitespacesAndNewlines)), open == nil {
                Button { expanded.toggle() } label: {
                    Text(verbatim: RoomRowPlan.expandLabel(expanded: expanded)).font(.system(size: 12, weight: .medium))
                        .foregroundStyle(hover ? Theme.ink : Theme.muted).frame(minHeight: 22).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain).onHover { hover = $0 }
            }
        }
    }

    private static var mutedStyle: MessageStyle {
        var s = MessageStyle.reading
        s.ink = Theme.muted
        return s
    }
}

/// The name line of a row: bold name, a small tag, the muted time.
struct RoomNameLine<Name: View>: View {
    let tag: String?
    let at: Int64
    var mark: String?
    @ViewBuilder var name: () -> Name
    /// "Today": set only where no day divider is on screen (a still); the Room's own rows show the clock alone.
    @Environment(\.roomNameDay) private var day

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            name()
            if let tag { Text(verbatim: tag).font(.system(size: CGFloat(RoomRowPlan.timeSize))).foregroundStyle(Theme.subtle) }
            Text(verbatim: day.map { "\($0) \(RoomRipples.clock(at))" } ?? RoomRipples.clock(at)).font(.system(size: CGFloat(RoomRowPlan.timeSize))).monospacedDigit().foregroundStyle(Theme.subtle)
            if let mark { Text(verbatim: "\u{00B7} \(mark)").font(.system(size: CGFloat(RoomRowPlan.timeSize))).foregroundStyle(Theme.subtle) }
        }
        .lineLimit(1)
        .padding(.bottom, 1)
        .accessibilityElement(children: .combine)
    }
}

extension EnvironmentValues {
    @Entry var roomNameDay: String?
}

// MARK: Separators

/// A day: a hairline either side of a quiet label.
struct RoomDaySeparator: View {
    let label: String

    var body: some View {
        HStack(spacing: 12) {
            Rectangle().fill(Theme.line).frame(height: 1)
            Text(verbatim: label).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.subtle).fixedSize()
            Rectangle().fill(Theme.line).frame(height: 1)
        }
        .roomSideInsets().padding(.top, 18).padding(.bottom, 12)
        .accessibilityElement(children: .ignore).accessibilityLabel(label).accessibilityAddTraits(.isHeader)
    }
}

/// "3 new" once: a line on both sides of a centred label, both in the unread token (`RoomUnreadStyle`: checked 4.5:1 text,
/// 3:1 line, light and dark).
struct RoomUnreadDivider: View {
    let count: Int

    var body: some View {
        HStack(spacing: 10) {
            Rectangle().fill(Theme.done).frame(height: 1)
            Text(verbatim: RoomUnread.label(count)).font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.done).fixedSize()
            Rectangle().fill(Theme.done).frame(height: 1)
        }
        .roomSideInsets().padding(.top, 14).padding(.bottom, 6)
        .accessibilityElement(children: .ignore).accessibilityLabel(RoomUnread.label(count))
    }
}

// MARK: Groups

/// One sender's run of messages (within five minutes of each other): the first row has the avatar and name, the others only
/// their text (the time on hover at the right edge). A Duck's avatar and name lead to its work (`RoomProfile.duckClickTarget`: its card, else its chat at the turn the message came from); a person's avatar and name open their profile; a click on a row's body opens nothing (`RoomRowPlan.click`). The ⋯ menu's Open entry is the explicit way.
struct RoomGroupView: View {
    @Environment(PondsModel.self) private var pondsModel
    let group: RoomMessageGroup
    let ducks: [RoomThread]
    let open: (String) -> Void
    let openTarget: (PondOpenTarget) -> Void
    let answer: (String, String) async -> String?
    let retry: (String) -> Void
    let makeJob: (String) -> Void
    let reply: ((RoomReply) -> Void)?
    let act: (String, RoomTaskAction, String?) -> Void

    @State private var hoverDuck = false
    @State private var focusRequest: String?
    @Environment(\.roomThreads) private var threads
    @Environment(\.roomThreadContext) private var thread
    @Environment(\.roomDuckReply) private var duckReply

    private var own: Bool { RoomRowPlan.isOwn(group.author) }
    private var members: [FlockMember] { pondsModel.homeProject.flatMap { pondsModel.detail(key: $0) }?.members ?? [] }
    /// "You" with a "you" tag for me, a person's own name for the rest, and the stable id their tint comes from.
    private var look: RoomPersonLook { RoomPersonLook.of(group.author, members: members) }
    private var displayName: String { look.name }
    /// The account's email, on hover of a name: for you, the "you" member's; for another person, the one member of that name.
    private var nameEmail: String? {
        if own { return members.first(where: \.you).flatMap(PersonName.emailLine) }
        return PersonName.email(forName: displayName, in: members)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(group.messages.enumerated()), id: \.element.id) { i, m in
                messageRow(m, index: i, first: RoomRowPlan.showsHeader(index: i))
                    .padding(.top, CGFloat(RoomRowPlan.leadAbove(index: i)))
            }
        }
    }

    private func opener(_ target: PondOpenTarget?) -> (() -> Void)? { target.map { t in { openTarget(t) } } }

    /// Arrow keys step between this run's rows; at either end the key falls through.
    private func step(from index: Int, _ s: RoomRowPlan.Step) -> Bool {
        guard let next = RoomRowPlan.moveFocus(from: index, count: group.messages.count, s) else { return false }
        focusRequest = group.messages[next].id
        return true
    }

    /// Where the group's avatar and name lead: the first message's chat and turn.
    private var groupTarget: PondOpenTarget? { group.messages.first.flatMap { PondClick.target(message: $0) } }

    private func plainText(_ m: RoomMessage) -> String {
        m.parts.compactMap { part -> String? in
            switch part { case .text(let t, _): t; default: nil }
        }.joined(separator: "\n\n")
    }

    private func messageRow(_ m: RoomMessage, index: Int, first: Bool) -> some View {
        let text = plainText(m)
        let offer = RoomThreads.offer(threadsOn: thread.enabled, isPost: m.postRef != nil, member: !thread.canReact)
        let hasThread = !thread.inPanel && ((m.postRef.map { thread.summary($0, 0) != nil } ?? false) || (RoomRowPlan.sender(of: m.author) == .duck && PondClick.target(message: m) != nil))
        let actions = RoomRowPlan.actions(for: m, text: text, canReply: reply != nil || (offer.reply && !thread.inPanel), threads: thread.inPanel ? .none : offer, canOpenThread: hasThread)
        let openLabel = RoomRowPlan.openMenuLabel(for: m.author, canOpen: PondClick.target(message: m) != nil)
        return RoomRow(
            first: first, avatar: { avatar }, at: m.at, actions: actions,
            perform: { a in perform(a, message: m, text: text) },
            openLabel: openLabel,
            open: opener(PondClick.target(message: m)),
            bodyOpens: RoomRowPlan.click(.body, sender: RoomRowPlan.sender(of: m.author), canOpen: PondClick.target(message: m) != nil) == .openChat,
            react: m.postRef.map { id in { e in thread.react(id, e) } },
            id: m.id, mentionsYou: m.mentionsYou, focusRequest: $focusRequest, step: { step(from: index, $0) },
            header: { header(m) },
            content: {
                ForEach(Array(m.parts.enumerated()), id: \.offset) { _, part in partView(m, part) }
                if !m.attachments.isEmpty { RoomAttachmentsView(attachments: m.attachments, pending: m.pending).padding(.top, 4) }
                if let id = m.postRef {
                    RoomReactionChips(postId: id, reactions: m.reactions)
                    RoomRepliesLine(postId: id)
                }
                if own, m.pending || m.failed { RoomSendLine(message: m, retry: retry).padding(.top, 2) }
            })
        .roomSearchMark(m.id)
        .opacity(m.pending ? 0.6 : 1)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(RoomRowPlan.voiceOverLabel(name: displayName, at: m.at, text: text, mentionsYou: m.mentionsYou))
        .accessibilityActions {
            ForEach(RoomRowPlan.voiceOverActions(actions: actions, openLabel: openLabel), id: \.name) { a in
                Button(a.name) {
                    switch a {
                    case .reply: perform(.reply, message: m, text: text)
                    case .openThread: perform(.openThread, message: m, text: text)
                    case .makeTask: perform(.makeTask, message: m, text: text)
                    case .copy: perform(.copy, message: m, text: text)
                    case .open: opener(PondClick.target(message: m))?()
                    case .react(let e): if let id = m.postRef { thread.react(id, e) }
                    }
                }
            }
        }
    }

    private func perform(_ a: RoomRowPlan.Action, message m: RoomMessage, text: String) {
        switch a {
        case .reply:
            // A Duck's message: Reply opens the Duck's thread panel quoting it.
            if RoomRowPlan.sender(of: m.author) == .duck, let target = PondClick.target(message: m), let duckReply {
                duckReply(target, m.postRef ?? m.postId, text); return
            }
            // With threads on, Reply opens the message's thread; the quote into the composer is what it was before.
            if thread.enabled, !thread.inPanel, let id = m.postRef { thread.open(id) }
            else if let r = RoomRowPlan.reply(to: m.author, quoting: text) { reply?(r) }
        case .react: break
        case .copy: NSPasteboard.general.clearContents(); NSPasteboard.general.setString(text, forType: .string)
        case .makeTask: if let id = m.postId { makeJob(id) }
        case .openThread:
            // A message with replies opens its thread; a Duck's message opens a thread with that Duck.
            if let id = m.postRef, thread.summary(id, 0) != nil { thread.open(id) }
            else { opener(PondClick.target(message: m))?() }
        }
    }

    // MARK: Avatar and name

    @ViewBuilder private var avatar: some View {
        let a = group.author
        if RoomRowPlan.click(.avatar, sender: RoomRowPlan.sender(of: a), canOpen: groupTarget != nil) == .openChat,
           let id = a.sessionId, let t = groupTarget {
            DuckHitAvatar(target: t, name: a.name, hovering: hoverDuck, set: { hoverDuck = $0 }, avatar: AnyView(DuckAvatar(sessionId: id, agent: a.agent)))
        } else if a.kind == .duck, let id = a.sessionId {
            DuckAvatar(sessionId: id, agent: a.agent)
        } else if let card {
            RoomProfileTrigger(card: card) { PersonAvatar(name: displayName, tintId: look.tintId) }
        } else {
            PersonAvatar(name: displayName, tintId: look.tintId)
        }
    }

    /// A person's profile (a Duck has none: it leads to its work).
    private var card: RoomProfile.Card? { RoomProfile.card(for: group.author, members: members) }

    private func header(_ m: RoomMessage) -> some View {
        let a = group.author
        let tag = look.tag
        return RoomNameLine(tag: tag, at: group.at, mark: RoomRowPlan.fallbackMark(for: m)) { nameText }
    }

    @ViewBuilder private var nameText: some View {
        let a = group.author
        let label = Text(verbatim: displayName).font(.system(size: CGFloat(RoomRowPlan.nameSize), weight: .semibold))
            .foregroundStyle(look.tintId.map { PersonTintColour.name($0) } ?? Theme.ink)
        if RoomRowPlan.click(.name, sender: RoomRowPlan.sender(of: a), canOpen: groupTarget != nil) == .openChat, let t = groupTarget {
            DuckHitName(target: t, name: a.name, hovering: hoverDuck, set: { hoverDuck = $0 }) { label }
        } else if let card {
            RoomProfileTrigger(card: card, help: nameEmail) { label }
        } else if let email = nameEmail {
            label.help(email)
        } else {
            label
        }
    }

    // MARK: Parts

    @ViewBuilder private func partView(_ m: RoomMessage, _ part: RoomPart) -> some View {
        switch part {
        case .text(let t, let tone):
            RoomTextPart(text: t, tone: tone, name: group.author.name, bubble: group.author.kind == .duck, open: group.author.kind == .duck ? opener(PondClick.target(part: part, in: m)) : nil)
        case .chip(let sid, let text): FilesChip(text: text) { open(sid) }.padding(.top, 5)
        case .ask(let card): AskCardView(card: card, answer: answer, open: open).padding(.top, 6)
        case .offer(let o): OfferView(offer: o, ducks: ducks, act: act).padding(.top, 6)
        }
    }
}

/// A message's words. An attention line (a Duck waiting on you) or a failed one wears its mark in front.
struct RoomTextPart: View {
    let text: String
    let tone: RoomPart.Tone
    let name: String
    /// A Duck's plain words sit in a bubble, three lines at most (the approved mock, still 05); a person's stay flat.
    var bubble = false
    let open: (() -> Void)?

    var body: some View {
        if bubble, tone == .normal {
            DuckBubble(text: text, name: name, open: open).padding(.top, 3)
        } else {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                switch tone {
                case .attention: Lucide(.triangleAlert, size: 14, color: Theme.warning).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                case .failed: Lucide(.circleX, size: 14, color: Theme.negative).alignmentGuide(.firstTextBaseline) { $0[.bottom] - 3 }
                case .normal: EmptyView()
                }
                RoomRowBody(text: text, name: name, open: open)
            }
        }
    }
}

extension EnvironmentValues {
    /// What a message's sending line needs: whether this is a Member's Room, whether the Owner's Mac is known to be away,
    /// and the Owner's name for "Waiting for <Owner>'s Mac".
    @Entry var roomSend = RoomSendContext(member: false, ownerReachable: true, ownerName: nil)
}

struct RoomSendContext: Equatable {
    var member: Bool
    var ownerReachable: Bool
    var ownerName: String?
}

/// Under your own message while it goes or when it failed: "Sending…", "Waiting for <Owner>'s Mac" or "Not sent" + Retry, at 12 pt.
/// The decision is `RoomSending.decide`; a pending line re-reads it every 15 s so a long wait turns into "Waiting".
struct RoomSendLine: View {
    let message: RoomMessage
    let retry: (String) -> Void
    @Environment(\.roomSend) private var ctx

    var body: some View {
        if message.pending && !message.failed {
            TimelineView(.periodic(from: .now, by: 15)) { t in line(at: t.date) }
        } else {
            line(at: Date())
        }
    }

    @ViewBuilder private func line(at now: Date) -> some View {
        let age = now.timeIntervalSince1970 - Double(message.at) / 1000
        let state = RoomSending.decide(pending: message.pending, failed: message.failed, ageSeconds: age, ownerReachable: ctx.ownerReachable, member: ctx.member)
        if let words = RoomSending.words(state, ownerName: ctx.ownerName) {
            let tone = state == .failed ? Theme.negative : Theme.muted
            HStack(spacing: 6) {
                Lucide(state == .failed ? .circleAlert : .clock, size: 14, color: tone)
                Text(verbatim: words).font(.system(size: CGFloat(RoomSending.minFontSize))).foregroundStyle(tone)
                if state == .failed {
                    Button { retry(message.id) } label: {
                        Text(verbatim: RoomCopy.retry).font(.system(size: CGFloat(RoomSending.minFontSize), weight: .medium)).foregroundStyle(Theme.negative).underline()
                    }
                    .buttonStyle(.squeakPlain)
                }
            }
            .accessibilityElement(children: .combine)
        }
    }
}
