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

    /// The seed a Duck's glyph is drawn from, given any chat of it.
    public func seed(forSession id: String) -> String { seeds[id] ?? id }
}
