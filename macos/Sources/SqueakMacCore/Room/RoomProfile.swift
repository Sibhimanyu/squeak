import Foundation

// Room v3: a click on a person's avatar or name opens a small profile (name, role, what they are doing, local time, Message,
// Mention); a click on a Duck's avatar or name goes to its work (the card it owns, else its chat). Pure: the views only draw.
// Nothing is invented: a line shows only when the Pond's member data (or the caller) knows it.

public enum RoomProfile {
    /// What the popover shows. Every line but the name is optional and absent when unknown.
    public struct Card: Equatable, Sendable {
        public var name: String
        /// The stable id the avatar's tint comes from (the same as the row's).
        public var tintId: String
        /// "Pond owner (you)", "Member", "Viewer"; nil when the person is not in the Pond's member list.
        public var roleLine: String?
        /// What they are doing right now, when the caller knows (a task title, say); nil otherwise.
        public var activity: String?
        /// "9:32 AM, same time zone"; nil when the person's time zone is not known.
        public var localTime: String?
        /// "Online now" from the member's presence; nil when not online or unknown.
        public var presence: String?
        /// The account's email, for a help tooltip; nil when none.
        public var email: String?
        /// Message and Mention need a name to address; you have neither for yourself.
        public var canMessage: Bool
    }

    public static func member(named name: String, in members: [FlockMember]) -> FlockMember? {
        let hits = members.filter { PersonName.shown($0) == name }
        return hits.count == 1 ? hits[0] : nil
    }

    /// "Pond owner (you)" for the Owner's own row; "Pond owner" for another Owner; else the role's word, "(you)" on mine.
    public static func roleLine(for m: FlockMember) -> String {
        let base = m.role == .owner ? "Pond owner" : m.role.word
        return m.you ? "\(base) (you)" : base
    }

    /// The profile for a person who wrote in the Room. A Duck has none (nil): it goes to its work, `duckClickTarget`.
    public static func card(for author: RoomMessageAuthor, members: [FlockMember], activity: String? = nil, localTime: String? = nil) -> Card? {
        guard author.kind != .duck else { return nil }
        let found = author.kind == .me ? members.first(where: \.you) : member(named: author.name, in: members)
        let name = author.kind == .me ? (found.map(PersonName.shown) ?? "You") : author.name
        let mine = author.kind == .me || (found?.you ?? false)
        return Card(
            name: name,
            tintId: author.kind == .me ? (found?.id ?? "name:you") : PersonTint.id(forName: author.name, in: members),
            roleLine: found.map(roleLine(for:)),
            activity: clean(activity),
            localTime: clean(localTime),
            presence: found.flatMap { $0.online ? "Online now" : nil },
            email: found.flatMap(PersonName.emailLine),
            canMessage: !mine)
    }

    private static func clean(_ s: String?) -> String? {
        let t = s?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return t.isEmpty ? nil : t
    }

    // MARK: Message and Mention

    /// The text "Mention" puts in the composer: "@Asha ". A name with spaces is kept whole, as the mention picker types it.
    public static func mentionText(name: String) -> String { "@" + name.trimmingCharacters(in: .whitespacesAndNewlines) + " " }

    /// The draft after Mention: the mention goes at the end (after a space when the draft does not end in one); nothing twice.
    public static func insertingMention(of name: String, into draft: String) -> String {
        let mention = mentionText(name: name)
        if draft.contains(mention) { return draft }
        if draft.isEmpty || draft.last?.isWhitespace == true { return draft + mention }
        return draft + " " + mention
    }

    // MARK: Duck click

    /// Where a click on a Duck's avatar or name leads.
    public enum DuckClick: Equatable, Sendable {
        /// The Duck owns open work: that Task's card (by Task id).
        case card(String)
        /// Otherwise its chat (by session id).
        case chat(String)
    }

    /// The Task a Duck owns that is still open (waiting, working or blocked; not merely proposed), newest first; else its chat.
    /// "Owns" is the Duck the Task was handed to (an offer or claim not yet taken up is not work). One function, so every avatar and name agrees.
    public static func duckClickTarget(sessionId: String, tasks: [RoomTask]) -> DuckClick {
        let open = tasks.filter { t in
            guard !t.proposed, t.state == .working || t.state == .waiting || t.state == .blocked else { return false }
            return t.handedTo?.sessionId == sessionId
        }
        if let newest = open.max(by: { ($0.updatedAt, $0.id) < ($1.updatedAt, $1.id) }) { return .card(newest.id) }
        return .chat(sessionId)
    }
}
