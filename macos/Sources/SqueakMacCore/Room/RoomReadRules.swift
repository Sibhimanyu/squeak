import Foundation

// Spec 19, slice 19.7: unread in the Room from the person's `readUpTo`, a Pond feed seq (flag `roomPostThreads`). The daemon
// holds the marker and counts for ponds that are not open (`src/native/room-unread.ts`, the same unit: a message from someone
// else); these pure rules decide the Room's own divider, when the marker advances, and the sidebar and row wording.

public enum RoomReadRules {
    /// Waiting after the last change before the marker is written, so scrolling does not write on every row.
    public static let debounce: Duration = .seconds(1)

    /// A message is unread when it is someone else's, is a Pond feed post, and is past `readUpTo`. A Pond never read has no unread.
    public static func isUnread(_ m: RoomMessage, authorIsMe: Bool, readUpTo: Int?, through: Int? = nil) -> Bool {
        guard let readUpTo, !authorIsMe, let seq = m.seq else { return false }
        return seq > readUpTo && seq <= (through ?? .max)
    }

    private static func unread(_ item: RoomItem, readUpTo: Int?, through: Int?) -> Int {
        guard case .group(let g) = item else { return 0 }
        return g.messages.filter { isUnread($0, authorIsMe: g.author.kind == .me, readUpTo: readUpTo, through: through) }.count
    }

    /// How many messages the divider counts. `through`: the newest seq when this visit began; anything newer arrived while the
    /// person was looking and is read as it comes.
    public static func unreadCount(_ items: [RoomItem], readUpTo: Int?, through: Int? = nil) -> Int {
        items.reduce(0) { $0 + unread($1, readUpTo: readUpTo, through: through) }
    }

    /// The "New" divider, once, before the first unread message (a group that straddles it is split there). With nothing
    /// unread, or a Pond never read, the items come back as they were.
    public static func insertDivider(into items: [RoomItem], readUpTo: Int?, through: Int? = nil) -> [RoomItem] {
        guard let readUpTo, let first = items.firstIndex(where: { unread($0, readUpTo: readUpTo, through: through) > 0 }) else { return items }
        var out = Array(items[..<first])
        var rest = Array(items[first...])
        if case .group(let g) = rest[0], let cut = g.messages.firstIndex(where: { isUnread($0, authorIsMe: g.author.kind == .me, readUpTo: readUpTo, through: through) }), cut > 0 {
            var before = g; before.messages = Array(g.messages[..<cut])
            var after = g; after.messages = Array(g.messages[cut...])
            out.append(.group(before))
            rest[0] = .group(after)
        }
        out.append(.unread(count: unreadCount(rest, readUpTo: readUpTo, through: through)))
        return out + rest
    }

    /// The newest feed seq shown in `items`.
    public static func newestSeq(_ items: [RoomItem]) -> Int? {
        items.compactMap { item -> Int? in
            guard case .group(let g) = item else { return nil }
            return g.messages.compactMap(\.seq).max()
        }.max()
    }

    /// What to write as `readUpTo`, or nil to write nothing: only while the window is visible and the Room is the shown page,
    /// only when the person reached the newest end (or is leaving it), and never below what is already held.
    public static func advance(current: Int?, newest: Int?, visible: Bool, roomShown: Bool, atBottom: Bool) -> Int? {
        guard visible, roomShown, atBottom, let newest, newest > (current ?? -1) else { return nil }
        return newest
    }

    /// True when nothing is unread: the Jump pill and the sidebar both say "caught up" by showing nothing.
    public static func caughtUp(readUpTo: Int?, latestSeq: Int) -> Bool { readUpTo.map { $0 >= latestSeq } ?? true }

    /// The sidebar's mark for a Pond: nothing at zero. Neutral (the unread token, never the failure red); `@` when you were mentioned.
    public struct PondMark: Equatable, Sendable {
        public var text: String
        public var mention: Bool
        public var spoken: String
    }

    public static func pondMark(unread: Int, mentions: Int) -> PondMark? {
        guard unread > 0 || mentions > 0 else { return nil }
        let n = max(unread, mentions)
        let text = mentions > 0 ? "@\(n)" : "\(n)"
        let words = mentions > 0
            ? "\(n) unread in the Room, \(mentions == 1 ? "one mentions you" : "\(mentions) mention you")"
            : "\(n) unread in the Room"
        return PondMark(text: text, mention: mentions > 0, spoken: words)
    }

    /// VoiceOver text for a message that mentions you.
    public static let mentionsYouWords = "mentions you"
}

/// Whether a post @mentions the person: `@Name` at the start or after a space, not followed by a letter or digit (the daemon's
/// `mentions`, so both sides agree), case-insensitive, any run of spaces in a name matching.
public enum RoomMentionYou {
    public static func mentions(_ text: String, names: [String]) -> Bool {
        guard !names.isEmpty else { return false }
        let range = NSRange(text.startIndex..., in: text)
        return names.contains { name in
            guard let re = patterns.pattern(for: name) else { return false }
            return re.firstMatch(in: text, range: range) != nil
        }
    }

    /// Compiled once per name for the life of the process: a Room rebuild asks about every post, and compiling an
    /// `NSRegularExpression` per post per name was about 98% of the rebuild. A name that cannot match is cached as nil.
    private static let patterns = PatternCache()

    private final class PatternCache: @unchecked Sendable {
        private let lock = NSLock()
        private var byName: [String: NSRegularExpression?] = [:]

        func pattern(for name: String) -> NSRegularExpression? {
            lock.lock(); defer { lock.unlock() }
            if let hit = byName[name] { return hit }
            let words = name.split(whereSeparator: \.isWhitespace).map { NSRegularExpression.escapedPattern(for: String($0)) }
            let re = words.isEmpty ? nil
                : try? NSRegularExpression(pattern: "(?:^|[^\\w@])@" + words.joined(separator: "\\s+") + "(?![\\w])", options: .caseInsensitive)
            if byName.count > 256 { byName.removeAll() }
            byName[name] = .some(re)
            return re
        }
    }
}

/// 19.7: the Owner's Mac tells the person once about an @mention in a Pond's Room. The daemon names the newest mention that has
/// not notified and was not read (`RoomReadState.mention`); this decides whether to post it and whether to record it as notified,
/// so a mention notifies once whatever device or surface saw it first (`notifiedUpTo`).
public enum RoomMentionNotice {
    public struct Plan: Equatable, Sendable {
        /// The macOS notification to post; nil posts none.
        public var note: PondNote?
        /// The `notifiedUpTo` to record after the plan ran; nil records nothing.
        public var record: Int?
    }

    /// `lookingAtRoom`: the window is visible and this Pond's Room is the shown page. Nothing is posted then, and nothing is
    /// recorded: reading to the bottom moves `readUpTo` past it. `notificationsOn` false records the mention without a banner,
    /// so turning notifications on later does not replay old mentions.
    public static func plan(_ s: RoomReadState, pondName: String, pondId: String?, lookingAtRoom: Bool, notificationsOn: Bool) -> Plan {
        guard let m = s.mention, !lookingAtRoom else { return Plan(note: nil, record: nil) }
        guard notificationsOn, let pondId else { return Plan(note: nil, record: m.seq) }
        let who = m.author.trimmingCharacters(in: .whitespacesAndNewlines)
        let note = PondNote(
            id: "room-mention-\(s.projectId)-\(m.seq)", kind: .roomMention,
            title: "\(who.isEmpty ? "Someone" : who) mentioned you in \(pondName)",
            body: RoomMessages.shorten(m.text.trimmingCharacters(in: .whitespacesAndNewlines), 140), pondId: pondId)
        return Plan(note: note, record: m.seq)
    }
}
