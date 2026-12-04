import Foundation

// The Room as a channel (mock docs/mocks/2026-12-04/room-channel, DESIGN.md 8.12): a header with the room's name, its people and
// Search; Messages and Threads tabs; a full-width conversation; a composer aligned to the channel edges with a hint line. Every
// metric, word and count the channel chrome draws comes from here, pure and tested; the views only place it. Nothing here is
// invented: names, people and replies come from the pond and the Room's own posts.

public enum RoomChannel {
    // MARK: Metrics (points)

    /// Side inset of the header, the conversation's text and the composer: 24 in a wide pane, 20 in a narrow one.
    public static let wideInset: Double = 24
    public static let narrowInset: Double = 20
    /// Below this pane width the inset is the narrow one (the mock's 950pt window, less its 180pt sidebar).
    public static let narrowBelow: Double = 740
    public static func sideInset(paneWidth: Double) -> Double { paneWidth < narrowBelow ? narrowInset : wideInset }

    public static let headerHeight: Double = 68
    public static let tabsHeight: Double = 39
    /// The composer card's corner radius (the mock's 10).
    public static let composerRadius: Double = 10
    /// A Task's card keeps a bounded surface (8pt radius, 12pt inner inset, 1pt border).
    public static let taskRadius: Double = 8
    public static let taskInset: Double = 12
    /// The 2pt rule beside a Duck update.
    public static let updateRule: Double = 2
    /// Member avatars in the header (the rest are counted in the line beside them).
    public static let headerAvatarLimit = 3
    /// The thread panel's own reply box and rows are smaller than the main conversation's (28pt avatar, 13pt text).
    public static let panelAvatar: Double = 28

    // MARK: Words

    /// "#abhishri": the pond's name as a channel name (lower case, words joined by a hyphen). Empty names read "room".
    public static func slug(_ name: String) -> String {
        let words = name.lowercased().split(whereSeparator: { $0.isWhitespace || $0 == "-" }).map(String.init)
        return words.isEmpty ? "room" : words.joined(separator: "-")
    }

    public static func hashName(_ name: String) -> String { "#" + slug(name) }
    public static func placeholder(name: String) -> String { "Message \(hashName(name)), or @ a Duck" }
    public static func connectingPlaceholder(name: String) -> String { "Connecting to \(hashName(name))\u{2026}" }
    /// The target picker's label while the message goes to the whole room.
    public static let everyone = "Everyone in the room"
    public static let loadingLine = "Loading room messages\u{2026}"
    public static let search = "Search"

    /// The line under the composer (left) and its send keys (right).
    public static let hint = "Messages stay in this room. @mention a Duck to bring it in."
    public static let loadingHint = "Your saved draft will be here when the room is ready."
    public static let sendKeys = "\u{21B5} Send \u{00B7} \u{21E7}\u{21B5} New line"

    public static func emptyTitle(name: String) -> String { "This is the start of \(hashName(name))" }
    public static let emptyBody = "A shared place to ask questions, follow the work and keep your Ducks in the conversation."
    public static let emptyFirst = "Your first message starts the conversation."

    /// "5 members", "1 member"; nil when nobody is known (the header then shows no count).
    public static func memberLine(count: Int) -> String? {
        guard count > 0 else { return nil }
        return count == 1 ? "1 member" : "\(count) members"
    }

    /// The avatars the header shows: the first few names, in the pond's own order, and no avatar for a blank name.
    public static func headerAvatars(names: [String], limit: Int = headerAvatarLimit) -> [String] {
        Array(names.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.prefix(limit))
    }

    // MARK: Tabs

    public enum Tab: String, Equatable, Sendable, CaseIterable {
        case messages = "Messages", threads = "Threads"
    }

    public struct TabItem: Equatable, Sendable {
        public var tab: Tab
        /// The count beside the label (Threads only); nil shows none.
        public var count: Int?
        public var label: String { tab.rawValue }
    }

    /// Messages always; Threads only when the host serves replies (`threadsOn`), with how many messages have replies.
    public static func tabs(threadsOn: Bool, threadCount: Int) -> [TabItem] {
        var out = [TabItem(tab: .messages, count: nil)]
        if threadsOn { out.append(TabItem(tab: .threads, count: threadCount > 0 ? threadCount : nil)) }
        return out
    }

    /// The tab to show: Threads falls back to Messages when the host stops serving replies.
    public static func effective(_ tab: Tab, threadsOn: Bool) -> Tab { threadsOn ? tab : .messages }

    // MARK: Threads

    public struct ThreadSummary: Equatable, Sendable, Identifiable {
        public var id: String { rootId }
        public var rootId: String
        public var replies: Int
        /// Time of the newest live reply (ms).
        public var lastAt: Int64
    }

    /// Every message that has live replies, newest reply first (recent on top). A deleted reply does not count; a reply whose
    /// first message is out of the held window still lists (its words are fetched when it is opened).
    public static func threads(in posts: [RoomPost]) -> [ThreadSummary] {
        var count: [String: Int] = [:]
        var last: [String: Int64] = [:]
        for p in posts where !p.deleted {
            guard let root = p.threadOf, root != p.id else { continue }
            count[root, default: 0] += 1
            last[root] = max(last[root] ?? 0, p.at)
        }
        return count.map { ThreadSummary(rootId: $0.key, replies: $0.value, lastAt: last[$0.key] ?? 0) }
            .sorted { ($0.lastAt, $1.rootId) > ($1.lastAt, $0.rootId) }
    }

    /// Time of a message's newest live reply, nil with none.
    public static func lastReplyAt(to root: String, in posts: [RoomPost]) -> Int64? {
        posts.filter { $0.threadOf == root && !$0.deleted }.map(\.at).max()
    }

    /// The replies line under a message: "2 replies" and, when known, "Last reply 5:25 PM". The count is bold in the view.
    public static func replyLine(count: Int, lastAt: Int64?, clock: (Int64) -> String) -> (count: String, last: String?) {
        (count == 1 ? "1 reply" : "\(count) replies", lastAt.map { "Last reply \(clock($0))" })
    }

    /// A message's words as one line for the Threads list: the first non-empty line, cut at `limit` characters.
    public static func excerpt(_ text: String, limit: Int = 140) -> String {
        let line = text.split(whereSeparator: \.isNewline).map { $0.trimmingCharacters(in: .whitespaces) }.first { !$0.isEmpty } ?? ""
        return line.count <= limit ? line : String(line.prefix(limit - 1)) + "\u{2026}"
    }

    public static let noThreads = "No replies yet. Reply to a message to start a thread."
}
