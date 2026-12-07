import Foundation

// DESIGN.md 8.12, the Room as flat rows (Slack or Cliq style): avatar, bold name, muted time, the text on the page with no
// box. Every number and word the feed draws from here is pure and tested; the views only place them. Grouping itself (one
// sender, five minutes) is `RoomRowPlan.continuesGroup` over `RoomMessages.groupGap`; the feed stays append-only and id-stable.

public enum RoomRowPlan {
    // MARK: Metrics (points; the mock-up's direction B)

    public static let avatar: Double = 28
    /// Between the avatar column and the text.
    public static let gutterGap: Double = 12
    /// The channel mock (docs/mocks/2026-12-04/room-channel): the first row of a group (a new sender) pads 7 above and below
    /// and leads 9 more; a continuation of the same sender pads 3, so a run reads as one block.
    public static let rowPad: Double = 7
    public static let continuationPad: Double = 3
    /// Extra room above the first row of a group (a new name).
    public static let groupLead: Double = 9
    public static func padTop(first: Bool) -> Double { first ? rowPad : continuationPad }
    public static func padBottom(first: Bool) -> Double { first ? rowPad : continuationPad }
    /// The widest a message's text runs, so lines keep a readable measure in a wide window (the row itself, its hover and its
    /// divider span the whole channel).
    public static var readingWidth: Double { Tokens.Workbench.contentWidth - textInset }
    public static let nameSize: Double = 14
    public static let timeSize: Double = 12
    /// Where every inline card (Task, question, canvas) starts: under the name, in the text column.
    public static var textInset: Double { avatar + gutterGap }

    // MARK: One card width, one inset (18.6)

    /// Every inline card the Room draws under a name (question, offer, Task, plan, canvas, hand-off detail) is at most this wide, as
    /// the mock's `.card` (560): one width, so cards line up down the feed.
    /// The text column of the one content width (`Tokens.Workbench.contentWidth`): cards end where the feed's text ends.
    public static var cardWidth: Double { Tokens.Workbench.contentWidth - textInset }

    // MARK: Who gets what

    /// Mine read "You" with a "you" tag (`RoomPersonLook`); no line beside the row.
    public static func isOwn(_ author: RoomMessageAuthor) -> Bool { author.kind == .me }

    /// The small word beside a name: only "you" on my own rows. A Duck is never tagged "Claude", "Codex" or "Duck" in the Room:
    /// teammates read names, and which agent runs a Duck is not theirs to care about.
    public static func tag(for author: RoomMessageAuthor) -> String? { isOwn(author) ? "you" : nil }

    /// A group's first row carries the avatar, name and time; the rest of the run shows only its text (the time on hover).
    public static func showsHeader(index: Int) -> Bool { index == 0 }

    /// The mark under a Duck message the host wrote itself.
    public static let fallbackWords = "written by Squeak"
    public static func fallbackMark(for message: RoomMessage) -> String? { message.fallback ? fallbackWords : nil }

    // MARK: Long messages

    /// A message shows in full; only an unusually long one ends after this many lines with "Open in <name>'s chat".
    public static let longLines = 12
    /// Characters per line of the reading column (about 650 points of 14 point text); used to estimate wrapping without measuring
    /// (measuring made rows change height after they were drawn).
    public static let charsPerLine = 86

    /// Lines the text takes: each source line wraps, a blank line is a paragraph gap that counts as one.
    public static func estimatedLines(_ text: String) -> Int { lineCosts(text).reduce(0, +) }

    static func lineCosts(_ text: String) -> [Int] {
        text.split(separator: "\n", omittingEmptySubsequences: false).map { l in
            let n = l.trimmingCharacters(in: .whitespaces).count
            return max(1, (n + charsPerLine - 1) / charsPerLine)
        }
    }

    public static func isLong(_ text: String) -> Bool { estimatedLines(text) > longLines }

    /// A Duck's plain message shows this many lines, then "Show more" (the approved Room cards mock, still 05); open, it is bounded
    /// by `longLines` and hands off to the Duck's thread.
    public static let duckClampLines = 3
    /// Whether a Duck's message is cut at `duckClampLines`: the text is longer than that, estimated from the text so the row is the
    /// same height from its first draw.
    public static func clampsDuckMessage(_ text: String) -> Bool {
        estimatedLines(text.trimmingCharacters(in: .whitespacesAndNewlines)) > duckClampLines
    }

    public struct Clip: Equatable, Sendable {
        public var shown: String
        public var clipped: Bool
    }

    /// The text to draw: all of it, or its first `longLines` lines (cut between lines, a code fence closed so the block still
    /// draws as code) when it is unusually long. Pure on the text, so a row never changes height after it is drawn.
    public static func clip(_ text: String, lines limit: Int = longLines) -> Clip {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard estimatedLines(t) > limit else { return Clip(shown: t, clipped: false) }
        let lines = t.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
        let costs = lineCosts(t)
        var used = 0, keep = 0
        while keep < lines.count, used + costs[keep] <= limit { used += costs[keep]; keep += 1 }
        if keep == 0 {
            // One enormous line: cut at a word.
            var cut = String(lines[0].prefix(limit * charsPerLine))
            if let sp = cut.lastIndex(of: " ") { cut = String(cut[..<sp]) }
            return Clip(shown: cut + "\u{2026}", clipped: true)
        }
        var shown = Array(lines[..<keep])
        while let last = shown.last, last.trimmingCharacters(in: .whitespaces).isEmpty { shown.removeLast() }
        let fences = shown.filter { $0.trimmingCharacters(in: .whitespaces).hasPrefix("```") }.count
        if fences % 2 == 1 { shown.append("```") }
        return Clip(shown: shown.joined(separator: "\n"), clipped: true)
    }

    /// What a row draws: the cut text, or all of it once the person pressed "Show more" (a message with no chat to open).
    public static func shown(_ text: String, expanded: Bool) -> Clip {
        expanded ? Clip(shown: text.trimmingCharacters(in: .whitespacesAndNewlines), clipped: false) : clip(text)
    }

    /// The inline toggle under a long message that has no chat to open.
    public static func expandLabel(expanded: Bool) -> String { expanded ? "Show less" : "Show more" }

    /// "Open in Kit's chat".
    public static func openLabel(name: String) -> String {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? "Open in chat" : "Open in \(n)\u{2019}s chat"
    }

    // MARK: Hover actions

    public enum Action: String, Equatable, Sendable { case reply = "Reply", openThread = "Open thread", react = "React", makeTask = "Make task", copy = "Copy" }

    /// The pill is Reply and Open thread, then \u{22EF} (the approved mock, still 07); the other actions live in the \u{22EF} menu.
    public static func inPill(_ a: Action) -> Bool { a == .reply || a == .openThread }

    /// The pill's button height (points). The pill is an overlay: it adds no height to any row.
    public static let barHeight: Double = 20
    /// Padding between the pill's border and its buttons.
    public static let pillPad: Double = 2
    /// Mock-up radius (DESIGN.md 8.12).
    public static let pillRadius: Double = 9
    /// How far the pill's top edge sits above the row's top edge. At most `rowPad`, so it reaches only into the gap above (the
    /// previous row's bottom padding) and never covers that row's text.
    public static let pillRaise: Double = 3
    /// The pill's offset from the row's top edge (negative is up); the same hovered or not.
    public static var pillOffsetY: Double { -pillRaise }
    public static let glyphSize: Double = 11
    /// Pressable text in the pill is 12 points, the minimum.
    public static let pillTextSize: Double = 12
    /// A continuation row's time on hover: compact, in the avatar gutter beside its first line. Always laid out; only its opacity
    /// changes.
    public static let gutterTimeSize: Double = 11
    public static let gutterTimeTop: Double = 8
    /// The time shows on hover for a continuation row; the first row of a group shows it beside the name always.
    /// Hover and focus light a soft rounded shape on just the message's own row (Slack style), never a full-width box.
    public static let hoverRadius: Double = 8
    public static let hoverStrength: Double = 0.7
    /// How far the shape sits in from the pane edge: the content's side inset less a little bleed past the text, never negative.
    public static func hoverInset(sideInset: Double) -> Double { max(sideInset - 8, 0) }

    public static func timeOpacity(first: Bool, hover: Bool) -> Double { first ? 0 : (hover ? 1 : 0) }

    // MARK: Grouping

    /// Messages by one author within five minutes are one run: the avatar and name once, the rest tighter.
    /// Exactly five minutes still groups; one millisecond more starts a new group.
    public static func continuesGroup(sameAuthor: Bool, gapMs: Int64) -> Bool { sameAuthor && gapMs <= RoomMessages.groupGap }
    /// Space above a row: a group's first row has extra lead, the rest of the run none.
    public static func leadAbove(index: Int) -> Double { index == 0 ? groupLead : 0 }
    /// The bar is drawn on hover or keyboard focus only; it takes no layout, so the feed never changes height as the pointer passes.
    public static func barOpacity(hover: Bool, focusWithin: Bool) -> Double { hover || focusWithin ? 1 : 0 }

    /// The pill's buttons: Reply (never on my own), Make task (only where a Task can be made), Copy, in this order; then the ⋯ menu.
    ///
    /// With replies and reactions on (19.5, `threads`) a message that is a Room post also offers Reply (it opens the message's thread,
    /// your own too) and React, in that order; with it off the list is what it always was.
    ///
    /// `canOpenThread`: the message has a thread to open (replies under it, or a Duck whose thread it came from): Open thread follows Reply.
    public static func actions(for message: RoomMessage, text: String, canReply: Bool, threads: RoomThreads.Offer = .none, canOpenThread: Bool = false) -> [Action] {
        var out: [Action] = []
        if threads.reply, canReply { out.append(.reply) }
        else if !threads.reply, canReply, reply(to: message.author, quoting: text) != nil { out.append(.reply) }
        if canOpenThread { out.append(.openThread) }
        if threads.react { out.append(.react) }
        if message.canMakeTask, message.postId != nil { out.append(.makeTask) }
        out.append(.copy)
        return out
    }

    /// The ⋯ menu's one entry: where the row opens a Duck's chat (the Duck's own post, or the Duck a person's went to).
    public static func openMenuLabel(for author: RoomMessageAuthor, canOpen: Bool) -> String? {
        guard canOpen else { return nil }
        let n = author.name.trimmingCharacters(in: .whitespacesAndNewlines)
        return author.kind == .duck && !n.isEmpty ? "Open \(n)" : "Open Duck"
    }

    // MARK: Click targets (18.5)

    /// Who a row is from, for what a click does: a Duck, another person, you, or a system line.
    public enum Sender: Equatable, Sendable, CaseIterable { case duck, person, you, system }
    /// The three places on a row a click can land.
    public enum ClickPart: Equatable, Sendable, CaseIterable { case name, avatar, body }
    public enum ClickResult: Equatable, Sendable { case openChat, nothing }

    public static func sender(of author: RoomMessageAuthor) -> Sender {
        switch author.kind { case .duck: .duck; case .person: .person; case .me: .you }
    }

    /// The one table: a click on a Duck's name, avatar or message opens its thread (when there is a chat to open). A person's avatar,
    /// your own name and a system line do nothing; "Open Duck" in the pill's ⋯ menu is the explicit way for the rest.
    public static func click(_ part: ClickPart, sender: Sender, canOpen: Bool) -> ClickResult {
        guard sender == .duck, canOpen else { return .nothing }
        switch part { case .name, .avatar, .body: return .openChat }
    }

    // MARK: Keyboard and VoiceOver (18.5)

    /// Where keyboard focus can be inside one row: the row itself, then each pill button in order (Tab), the ⋯ last.
    public enum Focus: Hashable, Sendable { case row, bar(Int) }

    /// The pill shows on hover or when focus is anywhere in the row (the row or its pill): the same value for both.
    public static func pillVisible(hover: Bool, rowFocused: Bool, barFocused: Bool) -> Bool { hover || rowFocused || barFocused }

    /// A click gives a row keyboard focus, and focus draws the border and the pill. Focus that came from the pointer is released
    /// when the pointer leaves, otherwise the row stays lit forever; focus from Tab or the arrows stays.
    public static func releasesFocusOnExit(pointerInside: Bool, rowFocused: Bool, focusedByPointer: Bool) -> Bool {
        !pointerInside && rowFocused && focusedByPointer
    }

    /// Arrow keys move between the rows of one feed run. Nil at an end, so the key falls through to the system (Tab goes on).
    public enum Step: Sendable { case up, down }
    public static func moveFocus(from index: Int, count: Int, _ step: Step) -> Int? {
        guard count > 0, (0..<count).contains(index) else { return nil }
        let next = step == .up ? index - 1 : index + 1
        return (0..<count).contains(next) ? next : nil
    }

    /// Esc inside the pill goes back to the row; Esc on the row leaves focus alone.
    public static func escape(from focus: Focus?) -> Focus? {
        if case .bar = focus { return .row }
        return focus
    }

    /// Space and Return on a focused row do nothing (nothing destructive, nothing opens).
    public static let rowKeyActivates = false

    /// A VoiceOver custom action, one per pill action, plus Open when the row has somewhere to go.
    public enum VoiceOverAction: Equatable, Sendable {
        case reply, openThread, makeTask, copy, open(String), react(String)
        public var name: String {
            switch self {
            case .reply: Action.reply.rawValue
            case .openThread: Action.openThread.rawValue
            case .makeTask: Action.makeTask.rawValue
            case .copy: Action.copy.rawValue
            case .open(let label): label
            case .react(let emoji): RoomThreads.reactActionName(emoji)
            }
        }
    }

    /// Reply, Make task, Copy as the pill has them, then Open chat when `openLabel` is set.
    public static func voiceOverActions(actions: [Action], openLabel: String?) -> [VoiceOverAction] {
        // React has no single VoiceOver action: it is one action per quick emoji, after the others (`RoomThreads.quick`).
        var out = actions.compactMap { a -> VoiceOverAction? in
            switch a { case .reply: .reply; case .openThread: .openThread; case .react: nil; case .makeTask: .makeTask; case .copy: .copy }
        }
        if let openLabel { out.append(.open(openLabel)) }
        if actions.contains(.react) { out += RoomThreads.quick.map { .react($0) } }
        return out
    }

    /// "Today 15:02" or "Mon 30 Nov 15:02": the full time VoiceOver reads even where the visible time shows only on hover.
    public static func fullTime(_ at: Int64, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String {
        "\(RoomRipples.dayLabel(at, now: now, calendar: calendar, locale: locale)) \(RoomRipples.clock(at, calendar: calendar, locale: locale))"
    }

    /// "Anya, Today 15:02: the words". An empty text reads the sender and time only.
    public static func voiceOverLabel(name: String, at: Int64, text: String, now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current, mentionsYou: Bool = false) -> String {
        let head = "\(name), \(fullTime(at, now: now, calendar: calendar, locale: locale))" + (mentionsYou ? ", \(RoomMentionYou.mentionsYouWords)" : "")
        let body = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return body.isEmpty ? head : "\(head): \(body)"
    }

    // MARK: Replying

    /// Reply to someone else's message with one excerpt and an editable @mention in the Room draft.
    public static func reply(to author: RoomMessageAuthor, quoting text: String) -> RoomReply? {
        guard author.kind != .me else { return nil }
        let name = author.name.trimmingCharacters(in: .whitespacesAndNewlines)
        let lines = text.split(whereSeparator: \.isNewline)
            .map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }
        // When replying to a quoted reply, use the sender's words if available.
        guard !name.isEmpty, let line = lines.first(where: { !$0.hasPrefix(">") }) ?? lines.first else { return nil }
        return RoomReply(quote: RoomMessages.shorten(line, 90), mention: "@\(name)")
    }
}

/// "3 new" in the duck's yellow, once, before the first message from someone else that came in while the person was away. The
/// place is Attention's (`AttentionView.divider`: the seq the divider sits after) and the count is the daemon's unread count
/// when the divider was fixed (`AttentionStore.dividerCount`); the Mac measures no time and counts nothing. A group that straddles
/// the divider is split there; the first part keeps its id.
public enum RoomUnread {
    /// A message is after the divider when it is a Pond feed post past `divider` and not the person's own.
    private static func isNew(_ m: RoomMessage, mine: Bool, after divider: Int) -> Bool {
        guard !mine, let seq = m.seq else { return false }
        return seq > divider
    }

    private static func firstNew(_ item: RoomItem, after divider: Int) -> Bool {
        guard case .group(let g) = item else { return false }
        return g.messages.contains { isNew($0, mine: g.author.kind == .me, after: divider) }
    }

    /// `divider`: the seq Attention fixed (nil: none, the items come back as they were); `count`: the number to say.
    public static func insert(into items: [RoomItem], after divider: Int?, count: Int) -> [RoomItem] {
        guard let divider, count > 0, let first = items.firstIndex(where: { firstNew($0, after: divider) }) else { return items }
        var out = Array(items[..<first])
        var rest = Array(items[first...])
        if case .group(let g) = rest[0], let cut = g.messages.firstIndex(where: { isNew($0, mine: g.author.kind == .me, after: divider) }), cut > 0 {
            var before = g; before.messages = Array(g.messages[..<cut])
            var after = g; after.messages = Array(g.messages[cut...])
            out.append(.group(before))
            rest[0] = .group(after)
        }
        out.append(.unread(count: count))
        return out + rest
    }

    /// "3 new".
    public static func label(_ count: Int) -> String { "\(count) new" }
}

public struct RoomReply: Equatable, Sendable {
    public let quote: String
    public let mention: String

    /// Preserve written text, replacing the previous reply's leading mention if it is still there.
    public func insertingMention(in draft: String, replacing previous: RoomReply?) -> String {
        var body = draft[...]
        if let previous, previous.hasLeadingMention(in: body) {
            body = body.dropFirst(previous.mention.count).drop(while: { $0 == " " })
        }
        if hasLeadingMention(in: body) { return body == mention ? mention + " " : String(body) }
        return "\(mention) \(body)"
    }

    /// The quote is context. Use a typographic @ inside it so quoted names do not trigger Room mentions.
    public func messageText(_ draft: String) -> String {
        let excerpt = quote.replacingOccurrences(of: "@", with: "＠")
        return "> “\(excerpt)”\n\n\(draft)"
    }

    private func hasLeadingMention(in draft: Substring) -> Bool {
        draft.hasPrefix(mention) && (draft.dropFirst(mention.count).first?.isWhitespace ?? true)
    }
}

public enum RoomMoment {
    /// "Ruby 2 finished \u{00B7} Released Greenroom 1.8.5\u{2026}": one line, never wrapped; the summary is cut to `limit`.
    public static func line(name: String, verb: String, summary: String, limit: Int = 90) -> String {
        let s = summary.split(separator: "\n", omittingEmptySubsequences: true).first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
        let cut = s.count <= limit ? s : String(s.prefix(limit - 1)) + "\u{2026}"
        return cut.isEmpty ? "\(name) \(verb)" : "\(name) \(verb) \u{00B7} \(cut)"
    }

    /// A run of one Duck's moments as one line: "Ruby 2 \u{00B7} 4 updates".
    public static func foldLabel(name: String, updates: Int) -> String {
        "\(name) \u{00B7} \(updates) \(updates == 1 ? "update" : "updates")"
    }
}

extension PondClick {
    /// A Duck's avatar or name in the Room, wherever it shows (message group, note sender, moment line, Task owner): the
    /// Duck's session first, else the Duck the name belongs to; nil for a person (their avatar opens nothing).
    public static func duck(session: String?, name: String?, threads: [RoomThread]) -> PondOpenTarget? {
        if let session, !session.isEmpty { return .duck(session) }
        guard let name, !name.isEmpty else { return nil }
        return threads.first { $0.duckName == name }.map { .duck($0.sessionId) }
    }

    /// The "\u{2192} Dot 2" receiver of a Duck's note.
    public static func receiver(of note: RoomHandoff, threads: [RoomThread]) -> PondOpenTarget? {
        duck(session: nil, name: note.to, threads: threads)
    }

    /// The sender of a note.
    public static func sender(of note: RoomHandoff, threads: [RoomThread]) -> PondOpenTarget? {
        duck(session: note.fromSessionId, name: note.from, threads: threads)
    }

    /// A moment line's Duck.
    public static func target(status: RoomStatusLine, threads: [RoomThread]) -> PondOpenTarget? {
        duck(session: status.sessionId, name: status.name, threads: threads)
    }

    /// A Task card's owner Duck (the one that has the Task).
    public static func owner(of task: RoomTaskCard) -> PondOpenTarget? { task.opens.map(PondOpenTarget.duck) }

    /// A Task card's Open: its Duck's chat at the turn the Task began in, else the chat.
    public static func open(task: RoomTaskCard) -> PondOpenTarget? {
        guard let duck = task.opens else { return nil }
        return task.opensTurn.map { .turn(duck: duck, turnId: $0) } ?? .duck(duck)
    }
}
