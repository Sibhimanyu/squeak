import Foundation

// The Room as a channel (mock docs/mocks/2026-12-04/room-channel, DESIGN.md 8.12), Room v3: no header and no tabs; one centred
// column (`Tokens.Workbench.contentWidth`, the chat's width) holding the conversation and a composer with a hint line. Every
// metric, word and count the channel draws comes from here, pure and tested; the views only place it. Nothing here is invented:
// names, people and replies come from the pond and the Room's own posts.

public enum RoomChannel {
    // MARK: Metrics (points)

    /// Side inset of the header, the conversation's text and the composer: 24 in a wide pane, 20 in a narrow one.
    public static let wideInset: Double = 24
    public static let narrowInset: Double = 20
    /// Below this pane width the inset is the narrow one (the mock's 950pt window, less its 180pt sidebar).
    public static let narrowBelow: Double = 740
    public static func sideInset(paneWidth: Double) -> Double { paneWidth < narrowBelow ? narrowInset : wideInset }

    /// The widest the feed and the composer run: the chat's one content width plus the side inset on each side, so the text
    /// column is exactly `Tokens.Workbench.contentWidth` wide in a wide pane.
    public static func columnMax(sideInset: Double) -> Double { Tokens.Workbench.contentWidth + 2 * sideInset }
    /// The same in a pane `paneWidth` wide (what is left beside the sidebar and an open rail): the text column is
    /// `ContentColumn.width`, shared with the chat tab, plus the side inset on each side. An unmeasured pane (0) gets the full width.
    public static func columnMax(sideInset: Double, paneWidth: Double) -> Double {
        paneWidth > 1 ? ContentColumn.width(available: paneWidth) + 2 * sideInset : columnMax(sideInset: sideInset)
    }
    /// The composer card's corner radius (the mock's 10).
    public static let composerRadius: Double = 10
    /// A Task's card keeps a bounded surface (8pt radius, 12pt inner inset, 1pt border).
    public static let taskRadius: Double = 8
    public static let taskInset: Double = 12
    /// The 2pt rule beside a Duck update.
    public static let updateRule: Double = 2
    /// The thread panel's own reply box and rows are smaller than the main conversation's (28pt avatar, 13pt text).
    public static let panelAvatar: Double = 28

    // MARK: Words

    /// "#abhishri": the pond's name as a channel name (lower case, words joined by a hyphen). Empty names read "room".
    public static func slug(_ name: String) -> String {
        let words = name.lowercased().split(whereSeparator: { $0.isWhitespace || $0 == "-" }).map(String.init)
        return words.isEmpty ? "room" : words.joined(separator: "-")
    }

    public static func hashName(_ name: String) -> String { "#" + slug(name) }
    /// "Message heresay": the composer's placeholder is the pond's own name.
    public static func placeholder(name: String) -> String {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return "Message \(n.isEmpty ? "the room" : n)"
    }
    public static func connectingPlaceholder(name: String) -> String { "Connecting to \(hashName(name))\u{2026}" }
    /// The target picker's label while the message goes to the whole room.
    public static let everyone = "Everyone in the room"
    public static let loadingLine = "Loading room messages\u{2026}"

    /// The line under the composer (left) and its send keys (right).
    /// "Plain messages stay messages. @Bean or @Pip turns one into work." with the Pond's real Duck names (the first two, in
    /// the Pond's order, blank names skipped, repeats once); with none the line names no Duck.
    public static func hint(duckNames: [String]) -> String {
        var seen = Set<String>()
        let names = duckNames.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }.prefix(2).map { "@" + $0 }
        let lead = "Plain messages stay messages."
        switch names.count {
        case 0: return "\(lead) @mention a Duck to turn one into work."
        case 1: return "\(lead) \(names[0]) turns one into work."
        default: return "\(lead) \(names[0]) or \(names[1]) turns one into work."
        }
    }
    /// The names the hint line may use: the Pond's open Ducks, in the Pond's order (a chat that is no Duck's is not one).
    public static func hintDuckNames(_ threads: [RoomThread]) -> [String] {
        threads.filter { $0.duckId != nil && $0.isOpen }.map(\.duckName)
    }
    public static let loadingHint = "Your saved draft will be here when the room is ready."
    public static let sendKeys = "\u{21B5} Send \u{00B7} \u{21E7}\u{21B5} New line"

    public static func emptyTitle(name: String) -> String { "This is the start of \(hashName(name))" }
    public static let emptyBody = "A shared place to ask questions, follow the work and keep your Ducks in the conversation."
    public static let emptyFirst = "Your first message starts the conversation."

    /// Time of a message's newest live reply, nil with none.
    public static func lastReplyAt(to root: String, in posts: [RoomPost]) -> Int64? {
        posts.filter { $0.threadOf == root && !$0.deleted }.map(\.at).max()
    }

    /// The replies line under a message: "2 replies" and, when known, "Last reply 5:25 PM". The count is bold in the view.
    public static func replyLine(count: Int, lastAt: Int64?, clock: (Int64) -> String) -> (count: String, last: String?) {
        (count == 1 ? "1 reply" : "\(count) replies", lastAt.map { "Last reply \(clock($0))" })
    }
}
