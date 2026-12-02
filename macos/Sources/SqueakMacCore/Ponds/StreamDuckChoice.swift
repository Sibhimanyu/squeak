import Foundation

// What a click on a Stream row does once Ducks are in play (11.4b): open the one Duck, ask "Which Duck?", offer a new Duck, or
// (a Pond with no Git) open its Room. Owns that decision and the join of a Stream's Duck ids with the roster; must not work
// out membership (the daemon's `pondStreams.ducks` is the list) or start anything.

/// One Duck of a Stream as the "Which Duck?" popout draws it.
public struct StreamDuck: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String
    public var colourSeed: String
    /// The Duck's chat as the daemon rolls it up; only `.working` moves a glyph.
    public var mark: StreamGlyphState
    /// The host-written line ("Working", "Needs you", "Idle 4m", "Closed 3d ago"); nil when the host sent none.
    public var statusLine: String?
    public var currentSessionId: String?
    public var lastActiveAt: Int64?

    public init(id: String, name: String, colourSeed: String? = nil, mark: StreamGlyphState = .idle, statusLine: String? = nil,
                currentSessionId: String? = nil, lastActiveAt: Int64? = nil) {
        self.id = id; self.name = name; self.colourSeed = colourSeed ?? id; self.mark = mark; self.statusLine = statusLine
        self.currentSessionId = currentSessionId; self.lastActiveAt = lastActiveAt
    }
}

public enum StreamDuckChoice: Equatable, Sendable {
    /// A Pond with no Git has no Streams to choose from: its Room opens.
    case room
    /// No Duck is in the Stream: the popout holds only "New Duck in this Stream".
    case newDuck
    /// One Duck: open it, no popout.
    case open(StreamDuck)
    /// Two or more, newest first: "Which Duck?" plus "New Duck in this Stream".
    case popout([StreamDuck])

    /// A plain folder does not expand into Streams (the same rule the Pond header's git controls use).
    public static func expands(_ project: NativeProject?) -> Bool { FolderPond.showsGitControls(project) }

    public static func decide(_ ducks: [StreamDuck], isPlainFolder: Bool) -> StreamDuckChoice {
        if isPlainFolder { return .room }
        switch ducks.count {
        case 0: return .newDuck
        case 1: return .open(ducks[0])
        default: return .popout(ducks)
        }
    }

    /// The Stream's Ducks: the daemon's ids joined with the roster (a Duck the roster does not hold yet is left out until it
    /// does), newest first, ties in the daemon's order.
    public static func ducks(of stream: PondStream, roster: [PondDuck]) -> [StreamDuck] {
        let known = Dictionary(roster.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let found = stream.ducks.compactMap { id in
            known[id].map { d in
                StreamDuck(id: d.id, name: d.name, colourSeed: d.colourSeed, mark: SidebarStreams.mark(d.chatStatus ?? StatusRollup(state: .idle)),
                           statusLine: d.statusLine, currentSessionId: d.currentSessionId, lastActiveAt: d.lastActiveAt)
            }
        }
        return found.enumerated().sorted { a, b in
            let (x, y) = (a.element.lastActiveAt ?? .min, b.element.lastActiveAt ?? .min)
            return x != y ? x > y : a.offset < b.offset
        }.map(\.element)
    }

    /// The chat a Duck opens: its newest chat among `sessions` (given newest first), else its current one.
    public static func chat(of duck: StreamDuck, in sessions: [HostSession]) -> SessionKey? {
        if let s = sessions.first(where: { $0.duckId == duck.id }) { return s.key }
        guard let current = duck.currentSessionId else { return nil }
        return sessions.first { $0.key.hostSessionId == NativeAdapter.keyPrefix + current }?.key
    }
}
