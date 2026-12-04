import Foundation

// The chats listed under an unfolded Stream (PR D) and the sidebar's fold state for Ponds and Streams. Owns the grouping rule
// (a chat is in a Stream when its Duck is in the daemon's `pondStreams[].ducks`) and the newest-first order; must not decide
// membership itself, roll status up (the chat's own daemon `chatStatus` is read) or draw anything.

/// One chat row under a Stream: the chat, its Duck, and the mark from the daemon's status for that chat.
public struct StreamChatRow: Equatable, Sendable, Identifiable {
    public var key: SessionKey
    public var id: String { key.provider + "|" + key.hostSessionId }
    public var title: String
    public var duckId: String
    public var duckName: String
    public var colourSeed: String
    /// Working glyph only while this chat works; needs-you wins; idle draws nothing.
    public var mark: StreamGlyphState
    public var lastActiveAt: Date?
}

public enum StreamChats {
    /// All live chats whose Duck is in `stream`, newest first (ties keep the session order). A Duck in several Streams lists its
    /// chats under each. `roster` only names the Duck; a Duck the roster lacks is shown by its chat title.
    public static func rows(of stream: PondStream, sessions: [HostSession], roster: [PondDuck]) -> [StreamChatRow] {
        let members = Set(stream.ducks)
        let ducks = Dictionary(roster.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let found: [StreamChatRow] = sessions.compactMap { s in
            guard s.archivedAt == nil, let duck = s.duckId, members.contains(duck) else { return nil }
            let d = ducks[duck]
            return StreamChatRow(key: s.key, title: s.title, duckId: duck, duckName: d?.name ?? s.title, colourSeed: d?.colourSeed ?? duck,
                                 mark: SidebarStreams.mark(StatusRollup.counting([s.chatStatus])), lastActiveAt: s.lastActivityAt)
        }
        return found.enumerated().sorted { a, b in
            let (x, y) = (a.element.lastActiveAt ?? .distantPast, b.element.lastActiveAt ?? .distantPast)
            return x != y ? x > y : a.offset < b.offset
        }.map(\.element)
    }
}

/// The sidebar's open Ponds and open Streams, kept as newline-separated ids. A Pond with Streams starts FOLDED (so it is open
/// only when listed here); the set holds what the person opened.
public enum SidebarOpenSet {
    public static func ids(_ raw: String) -> Set<String> { Set(raw.split(separator: "\n").map(String.init)) }
    public static func raw(_ ids: Set<String>) -> String { ids.sorted().joined(separator: "\n") }
    public static func isOpen(_ id: String, in raw: String) -> Bool { ids(raw).contains(id) }
    public static func toggled(_ id: String, in raw: String) -> String {
        var set = ids(raw)
        if !set.insert(id).inserted { set.remove(id) }
        return Self.raw(set)
    }
    /// A Stream's key in the open set: Stream ids are workspace ids (and "main"), so scope them by Pond.
    public static func streamKey(project: String?, stream: String) -> String { (project ?? "") + "|" + stream }
}

/// Which fold store a Pond's chevron and its drawn children share. Every Pond in the Streams layout (a plain folder included:
/// it lists a Main row) folds through the open set, folded by default; the legacy folded set serves only the old layout and demo.
public enum SidebarFoldPlan {
    public static func usesOpenSet(streamsLayout: Bool, demo: Bool) -> Bool { streamsLayout && !demo }
}

/// Reads a double-click from timestamps, so the fold does not depend on the row surviving the first click's re-render.
public final class DoubleClickDetector: @unchecked Sendable {
    private var last: (id: String, at: TimeInterval)?
    public init() {}
    /// True when `id` was clicked within `interval` of its previous click; a double consumes the pair (a third click starts over).
    public func register(_ id: String, at time: TimeInterval, interval: TimeInterval) -> Bool {
        let isDouble = last.map { $0.id == id && time - $0.at >= 0 && time - $0.at <= interval } ?? false
        last = isDouble ? nil : (id, time)
        return isDouble
    }
}
