import Foundation

// Attention as the daemon serves it (src/native/attention.ts, routes/attention.ts): one `AttentionView` per scope. The Mac
// draws it and counts nothing: unread, the "New" divider and the Pond row's one mark are the daemon's. Every field the daemon
// may not send is optional, and a mark word this app does not know decodes to `.unknown` (drawn as no mark).

/// A place Attention keeps a marker for: a Pond's Room feed, a Duck's Room thread, or a chat's own transcript.
public struct AttentionScope: Sendable, Hashable, CustomStringConvertible {
    public enum Kind: String, Sendable { case pond, thread, chat }
    public var kind: Kind
    public var id: String
    public init(_ kind: Kind, _ id: String) { self.kind = kind; self.id = id }
    public static func pond(_ id: String) -> AttentionScope { AttentionScope(.pond, id) }
    public static func thread(_ duckId: String) -> AttentionScope { AttentionScope(.thread, duckId) }
    public static func chat(_ sessionId: String) -> AttentionScope { AttentionScope(.chat, sessionId) }
    /// `pond:<id>`, `thread:<duckId>`, `chat:<sessionId>`: the wire form.
    public var description: String { "\(kind.rawValue):\(id)" }
    public init?(_ wire: String) {
        guard let colon = wire.firstIndex(of: ":"), let k = Kind(rawValue: String(wire[..<colon])) else { return nil }
        let id = String(wire[wire.index(after: colon)...])
        guard !id.isEmpty else { return nil }
        self.init(k, id)
    }
}

public struct AttentionView: Sendable, Equatable, Decodable {
    public enum Mark: Sendable, Equatable { case waiting, unread, working, error, unknown }

    /// Where the person has read to (the scope's own seq).
    public var readUpTo: Int
    public var latestSeq: Int
    public var unread: Int
    public var mentions: Int
    /// Real decisions waiting on the person (a question or an approval).
    public var needsYou: Int
    /// The seq the "New" divider sits after; nil: no divider.
    public var divider: Int?
    /// The Pond row's one mark; nil: none. `.unknown` is a word from a newer daemon.
    public var mark: Mark?

    public init(readUpTo: Int = 0, latestSeq: Int = 0, unread: Int = 0, mentions: Int = 0, needsYou: Int = 0, divider: Int? = nil, mark: Mark? = nil) {
        self.readUpTo = readUpTo; self.latestSeq = latestSeq; self.unread = unread; self.mentions = mentions
        self.needsYou = needsYou; self.divider = divider; self.mark = mark
    }

    private enum CodingKeys: String, CodingKey { case readUpTo, latestSeq, unread, mentions, needsYou, divider, mark }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        readUpTo = max(0, (try? c.decode(Int.self, forKey: .readUpTo)) ?? 0)
        latestSeq = max(0, (try? c.decode(Int.self, forKey: .latestSeq)) ?? 0)
        unread = max(0, (try? c.decode(Int.self, forKey: .unread)) ?? 0)
        mentions = max(0, (try? c.decode(Int.self, forKey: .mentions)) ?? 0)
        needsYou = max(0, (try? c.decode(Int.self, forKey: .needsYou)) ?? 0)
        divider = try? c.decode(Int.self, forKey: .divider)
        switch try? c.decode(String.self, forKey: .mark) {
        case "waiting"?: mark = .waiting
        case "unread"?: mark = .unread
        case "working"?: mark = .working
        case "error"?: mark = .error
        case nil: mark = nil
        default: mark = .unknown
        }
    }

    /// The jump-to-latest pill's rule: something newer than what the person has seen, and the end is out of view. The pill never
    /// shows at the bottom (`atBottom`), and never when nothing newer than `seenSeq` has arrived.
    public static func jumpPillVisible(atBottom: Bool, latestSeq: Int, seenSeq: Int) -> Bool { !atBottom && latestSeq > seenSeq }
}

/// The Room header's counts for a Pond: its Ducks working, and its real decisions (the Mac counts neither).
public struct AttentionHeader: Sendable, Equatable, Decodable {
    public var working: Int
    public var needsYou: Int
    public init(working: Int = 0, needsYou: Int = 0) { self.working = working; self.needsYou = needsYou }
    private enum CodingKeys: String, CodingKey { case working, needsYou }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        working = max(0, (try? c.decode(Int.self, forKey: .working)) ?? 0)
        needsYou = max(0, (try? c.decode(Int.self, forKey: .needsYou)) ?? 0)
    }
}

/// The `attention` field of the Room page: the Pond's own view, each open Duck's thread view, and the header counts.
public struct RoomAttention: Sendable, Equatable, Decodable {
    public var pond: AttentionView?
    /// By Duck id.
    public var threads: [String: AttentionView]
    public var header: AttentionHeader?

    public init(pond: AttentionView? = nil, threads: [String: AttentionView] = [:], header: AttentionHeader? = nil) {
        self.pond = pond; self.threads = threads; self.header = header
    }

    private enum CodingKeys: String, CodingKey { case pond, threads, header }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        pond = try? c.decode(AttentionView.self, forKey: .pond)
        let raw = (try? c.decode([String: Failable<AttentionView>].self, forKey: .threads)) ?? [:]
        threads = raw.compactMapValues(\.value)
        header = try? c.decode(AttentionHeader.self, forKey: .header)
    }
}

/// An `attention` frame on the Room stream: `{ scope, ...view }`. A scope this app cannot read is no frame.
public struct AttentionFrame: Sendable, Equatable {
    public var scope: AttentionScope
    public var view: AttentionView

    public static func decode(_ data: Data) -> AttentionFrame? {
        struct Scoped: Decodable { var scope: String }
        guard let s = try? JSONDecoder().decode(Scoped.self, from: data), let scope = AttentionScope(s.scope),
            let view = try? JSONDecoder().decode(AttentionView.self, from: data) else { return nil }
        return AttentionFrame(scope: scope, view: view)
    }
}

/// `PUT /native/attention/screen`: what the Mac says is on screen (one entry per scope), and the daemon's answer.
public struct AttentionShown: Sendable, Equatable {
    public var scope: AttentionScope
    /// The newest seq in view.
    public var through: Int
    public var atBottom: Bool
    public init(scope: AttentionScope, through: Int, atBottom: Bool) { self.scope = scope; self.through = through; self.atBottom = atBottom }

    var wire: NativeJSON {
        .object(["scope": .string(scope.description), "through": .number(Double(max(0, through))), "atBottom": .bool(atBottom)])
    }
}

public enum AttentionScreenReply {
    /// `{ views: { "<scope>": view } }`; a scope or view this app cannot read is skipped.
    public static func decode(_ data: Data) -> [AttentionScope: AttentionView] {
        struct R: Decodable { var views: [String: Failable<AttentionView>] }
        guard let r = try? JSONDecoder().decode(R.self, from: data) else { return [:] }
        var out: [AttentionScope: AttentionView] = [:]
        for (key, v) in r.views { if let scope = AttentionScope(key), let view = v.value { out[scope] = view } }
        return out
    }
}

/// This app launch's id on the daemon: sent as `x-squeak-conn` on the Room stream and on every screen report, so the daemon can
/// forget what this Mac showed when its stream closes. Chosen once per launch.
public enum AttentionConnection {
    public static let header = "x-squeak-conn"
    public static let id = "mac-" + UUID().uuidString.lowercased()
}
