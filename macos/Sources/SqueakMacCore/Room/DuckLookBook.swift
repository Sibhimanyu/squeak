import Foundation

// One identity for a Duck's look. A Duck's colour is drawn from the daemon's `colourSeed`, never from a chat's id: a Duck's chat
// (session) changes over its life, so a colour hashed from whichever id a view holds drifts between surfaces and over time. The book
// resolves a session id to its Duck's seed, from what the daemon already sends (the Room's threads, the Pond's Duck list).
// A session no Duck owns draws from its own id, the one fallback.

public struct DuckLookBook: Sendable, Equatable {
    public static let empty = DuckLookBook()
    private var seeds: [String: String] = [:]

    public init() {}

    /// `roster` (the Pond's Ducks by current chat) fills what the Room's threads do not carry; the thread's own seed wins.
    public init(threads: [RoomThread], roster: [PondDuck] = []) {
        for d in roster { if let s = d.currentSessionId { seeds[s] = d.colourSeed } }
        for t in threads { if let seed = t.colourSeed ?? t.duckId { seeds[t.sessionId] = seed } }
    }

    /// The seeds the daemon put on the chat list (`colourSeed`), by every id a view may hold for the chat (its key, the host's
    /// `squeak-native:<id>`, the bare id). A chat the daemon gave no seed (a chat with no Duck) is left out: it keeps the old look.
    public init(sessions: [HostSession]) {
        for s in sessions {
            guard let seed = s.colourSeed, !seed.isEmpty else { continue }
            seeds[s.key.stringValue] = seed
            seeds[s.key.hostSessionId] = seed
            if let native = NativeSessionId(session: s)?.rawValue { seeds[native] = seed }
        }
    }

    /// The seed the daemon sent for this chat, when it sent one.
    public func daemonSeed(forSession id: String) -> String? { seeds[id] }

    /// The seed a Duck's glyph is drawn from, given any chat of it.
    public func seed(forSession id: String) -> String { seeds[id] ?? id }
}
