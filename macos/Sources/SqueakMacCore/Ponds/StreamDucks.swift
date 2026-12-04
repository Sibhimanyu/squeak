import Foundation

// Stream -> its Ducks (DESIGN.md 8.12, the Dashboard's Streams rail and the sidebar's unfolded Stream). One row per Duck on a
// Stream: who it is, what it is doing and which chat a click opens. Owns the join of the daemon's `pondStreams[].ducks` with the
// roster and this Mac's chats, the order (needs you, then working, then most recent) and the routing key; must not decide
// membership (the daemon's list is the list), roll a status up (the Duck's own `chatStatus` is read) or draw anything.

/// One Duck on a Stream.
public struct StreamDuckRow: Equatable, Sendable, Identifiable {
    public enum Status: Equatable, Sendable { case needsYou, working, idle }

    /// The Duck's id.
    public var id: String
    public var name: String
    public var colourSeed: String
    public var status: Status
    /// Working glyph only while the Duck works; needs-you and failed draw their own marks; idle draws nothing.
    public var mark: StreamGlyphState
    /// The Duck's current chat's title (nil when this Mac holds no chat for it).
    public var chatTitle: String?
    /// The chat a click opens (`AppModel.select`); nil for a Duck whose chat runs on another Mac: the row is shown and inert.
    public var key: SessionKey?
    /// What the Duck is doing right now (a plain step label), when the caller knows one.
    public var step: String?
    public var lastActiveAt: Date?

    /// "Working" or the step, "Needs you" or "Failed", "Idle \u{00B7} 4m".
    public func statusText(now: Date = Date()) -> String {
        switch (status, mark) {
        case (.needsYou, .failed): return "Failed"
        case (.needsYou, _): return "Needs you"
        case (.working, _): return step ?? "Working"
        case (.idle, _):
            let age = RelativeAge.short(lastActiveAt, now: now)
            return age.isEmpty ? "Idle" : "Idle \u{00B7} \(age)"
        }
    }
}

public enum StreamDucks {
    /// The last row of every Stream's list.
    public static let newDuckTitle = "New Duck in this Stream"

    /// The Ducks on `stream`: the daemon's ids joined with the roster (a Duck the roster lacks but a chat names is shown by its chat), a
    /// closed Duck left out. Order: needs you, then working, then most recent; ties keep the daemon's order. A Duck in several
    /// Streams is listed under each. `steps` maps a Duck id to what it is doing now (optional, from the Room's threads).
    public static func rows(stream: PondStream, sessions: [HostSession], roster: [PondDuck], steps: [String: String] = [:]) -> [StreamDuckRow] {
        let known = Dictionary(roster.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let live = sessions.filter { $0.archivedAt == nil }
        var seen = Set<String>()
        let found: [StreamDuckRow] = stream.ducks.compactMap { id in
            guard seen.insert(id).inserted else { return nil }
            let duck = known[id]
            if duck?.isOpen == false { return nil }
            let chats = live.filter { $0.duckId == id }
            let chat = chat(of: duck, in: chats)
            guard duck != nil || chat != nil else { return nil }
            let rollup = duck?.chatStatus ?? StatusRollup.counting(chat.map { [$0.chatStatus] } ?? [])
            let mark = SidebarStreams.mark(rollup)
            let status: StreamDuckRow.Status = mark == .waiting || mark == .failed ? .needsYou : (mark == .working ? .working : .idle)
            return StreamDuckRow(
                id: id, name: duck?.name ?? chat?.title ?? "Duck", colourSeed: duck?.colourSeed ?? id, status: status, mark: mark,
                chatTitle: chat?.title, key: chat?.key, step: status == .working ? steps[id] : nil,
                lastActiveAt: chat?.lastActivityAt ?? duck?.lastActiveAt.map { Date(timeIntervalSince1970: Double($0) / 1000) })
        }
        func rank(_ r: StreamDuckRow) -> Int { r.status == .needsYou ? 0 : (r.status == .working ? 1 : 2) }
        return found.enumerated().sorted { a, b in
            let (x, y) = (rank(a.element), rank(b.element))
            if x != y { return x < y }
            let (p, q) = (a.element.lastActiveAt ?? .distantPast, b.element.lastActiveAt ?? .distantPast)
            return p != q ? p > q : a.offset < b.offset
        }.map(\.element)
    }

    /// The Duck's current chat: the one the roster names, else its newest chat on this Mac.
    private static func chat(of duck: PondDuck?, in chats: [HostSession]) -> HostSession? {
        if let current = duck?.currentSessionId, let s = chats.first(where: { $0.key.hostSessionId == NativeAdapter.keyPrefix + current }) { return s }
        return chats.max { ($0.lastActivityAt ?? .distantPast) < ($1.lastActivityAt ?? .distantPast) }
    }
}
