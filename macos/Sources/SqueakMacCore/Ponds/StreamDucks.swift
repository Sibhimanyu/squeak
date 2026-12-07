import Foundation

// Stream -> its Ducks (DESIGN.md 8.12, the Dashboard's Streams rail and the sidebar's unfolded Stream). One row per Duck on a
// Stream: who it is, what it is doing and which chat a click opens. Reads the daemon's `pondStreams[].duckList` (every Duck,
// open ones then closed, each with its state) and this Mac's chats (only to find the chat a click opens); must not join the
// roster, decide membership, roll a status up, reorder what the daemon ordered, or draw anything.

/// One Duck on a Stream.
public struct StreamDuckRow: Equatable, Sendable, Identifiable {
    public enum Status: Equatable, Sendable { case needsYou, working, idle }

    /// The Duck's id.
    public var id: String
    public var name: String
    public var colourSeed: String
    public var status: Status
    /// A closed Duck: listed under the Stream's folded "Closed" section; it draws no mark.
    public var isClosed: Bool
    /// Working glyph only while the Duck works; needs-you draws its own mark; idle and closed draw nothing.
    public var mark: StreamGlyphState
    /// The host-written line ("Working", "Needs you", "Idle 4m", "Closed 3d ago"); nil when the host sent none.
    public var statusLine: String?
    /// The Duck's current chat's title (nil when this Mac holds no chat for it).
    public var chatTitle: String?
    /// The chat a click opens (`AppModel.select`); nil for a Duck whose chat runs on another Mac: the row is shown and inert.
    public var key: SessionKey?
    /// What the Duck is doing right now (a plain step label), when the caller knows one.
    public var step: String?
    public var lastActiveAt: Date?

    /// The host's line when it sent one; else "Working" or the step, "Needs you", "Closed", "Idle \u{00B7} 4m".
    public func statusText(now: Date = Date()) -> String {
        if isClosed { return statusLine ?? "Closed" }
        switch status {
        case .needsYou: return statusLine ?? "Needs you"
        case .working: return step ?? statusLine ?? "Working"
        case .idle:
            if let statusLine { return statusLine }
            let age = RelativeAge.short(lastActiveAt, now: now)
            return age.isEmpty ? "Idle" : "Idle \u{00B7} \(age)"
        }
    }
}

/// A Stream's Ducks split for drawing: the open ones, then the closed ones that fold under "Closed \u{00B7} N".
public struct StreamDuckSections: Equatable, Sendable {
    public var open: [StreamDuckRow]
    public var closed: [StreamDuckRow]
    public init(open: [StreamDuckRow] = [], closed: [StreamDuckRow] = []) { self.open = open; self.closed = closed }
    public var closedTitle: String { StreamDucks.closedTitle(closed.count) }
}

public enum StreamDucks {
    /// The last row of every Stream's list.
    public static let newDuckTitle = "New Duck in this Stream"
    public static func closedTitle(_ count: Int) -> String { "Closed \u{00B7} \(count)" }

    /// The Stream's Ducks as the daemon lists them (open newest first, then closed newest first; the order is kept). A Duck in
    /// several Streams is listed under each. `steps` maps a Duck id to what it is doing now (optional, from the Room's threads).
    public static func sections(stream: PondStream, sessions: [HostSession], steps: [String: String] = [:]) -> StreamDuckSections {
        let live = sessions.filter { $0.archivedAt == nil }
        var seen = Set<String>()
        var out = StreamDuckSections()
        for wire in stream.duckList where seen.insert(wire.id).inserted {
            let chat = chat(of: wire, in: live.filter { $0.duckId == wire.id })
            let status: StreamDuckRow.Status = wire.state == .needsYou ? .needsYou : (wire.state == .working ? .working : .idle)
            let mark: StreamGlyphState = status == .needsYou ? .waiting : (status == .working ? .working : .idle)
            let row = StreamDuckRow(
                id: wire.id, name: wire.name, colourSeed: wire.colourSeed, status: status, isClosed: wire.isClosed, mark: mark, statusLine: wire.statusLine,
                chatTitle: chat?.title, key: chat?.key, step: status == .working ? steps[wire.id] : nil,
                lastActiveAt: wire.lastActiveAt.map { Date(timeIntervalSince1970: Double($0) / 1000) } ?? chat?.lastActivityAt)
            if wire.isClosed { out.closed.append(row) } else { out.open.append(row) }
        }
        return out
    }

    /// The Duck's current chat: the one the daemon names, else its newest chat on this Mac.
    private static func chat(of duck: StreamDuckWire, in chats: [HostSession]) -> HostSession? {
        if let current = duck.currentSessionId, let s = chats.first(where: { $0.key.hostSessionId == NativeAdapter.keyPrefix + current }) { return s }
        return chats.max { ($0.lastActivityAt ?? .distantPast) < ($1.lastActivityAt ?? .distantPast) }
    }
}
