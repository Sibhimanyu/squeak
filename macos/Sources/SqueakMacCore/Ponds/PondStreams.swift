import Foundation

// A Pond's Streams as the daemon's `/state.pondStreams[pondId]` carries them (spec 11), and the sidebar rows drawn from
// them. This owns decoding (tolerant of missing or unknown keys) and the words a row shows; it must not group, sort,
// count or decide status: the daemon orders the list (Main first, then newest activity) and rolls the status up.

public struct PondStream: Equatable, Sendable, Identifiable, Decodable {
    public static let mainId = "main"
    public var id: String
    public var name: String
    public var branch: String
    public var isMain: Bool
    /// Duck ids; a Duck in several Streams is in each.
    public var ducks: [String]
    /// The daemon's rollup of its Ducks' chats (needs you, then working, then failed, else idle).
    public var status: StatusRollup
    public var added: Int
    public var removed: Int
    /// False for a working copy only Git knows about (made outside Squeak).
    public var hasRow: Bool
    public var path: String?
    public var lastActiveAt: Date?

    enum CodingKeys: String, CodingKey { case id, name, branch, main, ducks, status, added, removed, hasRow, path, lastActiveAt }
    private struct Status: Decodable { var activity: String?; var working: Int?; var needsYou: Int? }

    public init(id: String, name: String = "", branch: String = "", isMain: Bool = false, ducks: [String] = [], status: StatusRollup = StatusRollup(state: .idle),
                added: Int = 0, removed: Int = 0, hasRow: Bool = true, path: String? = nil, lastActiveAt: Date? = nil) {
        self.id = id; self.name = name; self.branch = branch; self.isMain = isMain; self.ducks = ducks; self.status = status
        self.added = added; self.removed = removed; self.hasRow = hasRow; self.path = path; self.lastActiveAt = lastActiveAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? ""
        branch = c.lenient(String.self, .branch) ?? ""
        isMain = c.lenient(Bool.self, .main) ?? (id == Self.mainId)
        ducks = (c.lenient([Failable<String>].self, .ducks) ?? []).compactMap(\.value)
        let s = c.lenient(Status.self, .status)
        status = StatusRollup.of(activity: s?.activity, working: s?.working, needsYou: s?.needsYou) ?? StatusRollup(state: .idle)
        added = max(0, c.lenient(Int.self, .added) ?? 0)
        removed = max(0, c.lenient(Int.self, .removed) ?? 0)
        hasRow = c.lenient(Bool.self, .hasRow) ?? true
        path = c.lenient(String.self, .path)
        lastActiveAt = c.lenient(Double.self, .lastActiveAt).map { Date(timeIntervalSince1970: $0 / 1000) }
    }
}

/// One Duck's small avatar on a Stream row: the Duck as the roster knows it, else only its id.
public struct StreamAvatar: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String?
    public var colourSeed: String
}

/// One sidebar row of a Pond: everything it draws, read from the wire Stream.
public struct StreamRow: Equatable, Sendable, Identifiable {
    public var id: String
    public var title: String
    public var isMain: Bool
    public var branch: String
    /// The one mark slot: waiting (needs you) wins over working; failed shows its own; idle draws nothing.
    public var mark: StreamGlyphState
    public var avatars: [StreamAvatar]
    public var added: Int
    public var removed: Int
    public var lastActiveAt: Date?
    public var hasRow: Bool
    public var path: String?
    public var status: StatusRollup

    public var hasChanges: Bool { added > 0 || removed > 0 }
    /// The change counts as the row writes them ("184", "3k"); nil when nothing changed.
    public var changeWords: (added: String, removed: String)? {
        hasChanges ? (DiffStatFormat.abbreviate(added), DiffStatFormat.abbreviate(removed)) : nil
    }
    public func age(now: Date = Date()) -> String { RelativeAge.short(lastActiveAt, now: now) }
    /// VoiceOver and tooltip: "Transcript search, 1 working, +184 -32".
    public var accessibilityLabel: String {
        var words = status.label(for: title)
        if let c = changeWords { words += ", +\(c.added) \u{2212}\(c.removed)" }
        return words
    }
}

public enum SidebarStreams {
    /// The rows of one Pond in the daemon's order. `ducks` is the roster, used only to put a name and colour to a Duck id
    /// (a Duck the roster does not hold still gets an avatar, seeded by its id). A Duck in two Streams is in both rows.
    public static func rows(_ streams: [PondStream], ducks: [PondDuck] = []) -> [StreamRow] {
        let known = Dictionary(ducks.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return streams.map { s in
            let named = [s.name, s.branch].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
            return StreamRow(
                id: s.id, title: s.isMain ? MainPlace.name : (named ?? "Stream"), isMain: s.isMain, branch: s.branch, mark: mark(s.status),
                avatars: s.ducks.map { id in StreamAvatar(id: id, name: known[id]?.name, colourSeed: known[id]?.colourSeed ?? id) },
                added: s.added, removed: s.removed, lastActiveAt: s.lastActiveAt, hasRow: s.hasRow, path: s.path, status: s.status)
        }
    }

    /// The one mark slot reads the daemon's rollup, which already ranks needs you over working: the glyph moves only
    /// while a Duck of the Stream works. Idle (and unread) draw nothing.
    static func mark(_ status: StatusRollup) -> StreamGlyphState {
        switch status.state {
        case .waiting, .working, .failed: status.state
        case .idle, .unread: .idle
        }
    }
}
