import Foundation

// What is left of Spec 19.7's read rules on the Mac: nothing that decides read or unread. The daemon's Attention holds the person's
// place (`readUpTo`), the "New" divider and the Pond row's mark (`AttentionStore`); the Mac reports what is on screen
// (`ScreenReporter`) and draws what comes back. This file keeps the @mention matcher and the once-only mention notice.

/// Whether a post @mentions the person: `@Name` at the start or after a space, not followed by a letter or digit (the daemon's
/// `mentions`, so both sides agree), case-insensitive, any run of spaces in a name matching.
public enum RoomMentionYou {
    /// VoiceOver text for a message that mentions you.
    public static let mentionsYouWords = "mentions you"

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
