import Foundation

public enum MessageRole: String, Codable, Sendable, Hashable {
    case user, assistant
}

/// How a message meets an agent that is mid-turn: queue waits for the turn to end, steer goes into it.
public enum SendMode: String, Codable, Sendable, Hashable {
    case queue, steer
}

/// What the daemon reports happened to an accepted message. Nil on a message from a daemon that
/// predates queue and steer, which reads as plain "Sent".
public enum Delivery: String, Codable, Sendable, Hashable {
    case sent, queued, steered
}

/// draft -> pending -> accepted | uncertain | refused | notSent, and then
/// `confirmed` once the message is seen in the host transcript.
/// Nothing in this lifecycle ever re-sends.
public enum MessageState: Hashable, Codable, Sendable {
    case draft
    case pending
    /// `note` is set when what was asked for could not be done (steer fell back to queue).
    case accepted(via: String, delivery: Delivery? = nil, note: String? = nil)
    case uncertain(reason: String)
    case refused(reason: String)
    case notSent(reason: String)
    case confirmed
}

public struct ChatMessage: Hashable, Codable, Sendable, Identifiable {
    /// Host id for transcript messages; `local-<clientId>` for messages we sent
    /// that the transcript has not shown yet.
    public var id: String
    public var role: MessageRole
    public var text: String
    public var at: Date?
    public var turnId: String?
    /// Set on messages we sent (and on the host copy once confirmed).
    public var clientId: UUID?
    public var state: MessageState?
    /// An assistant message that followed a confirmed send of ours.
    public var inReplyTo: UUID?
    /// How the daemon said our send was delivered, kept once the transcript confirms it so the
    /// "Queued" / "Steered" line survives; nil on messages that never went through us.
    public var delivery: Delivery?
    public var deliveryNote: String?
    /// The row's position in the host's table (Conductor's rowid, as digits): paging for what precedes
    /// this message starts "before" it. Nil on messages we sent that the transcript has not shown, and on
    /// hosts that cannot page.
    public var cursor: String?
    /// A Squeak chat's message the person steered into a running turn: drawn inline in the stream as a steer card.
    public var steered: Bool?
    /// A teammate's name on a message they sent into this chat from a pond ("Aarav"); nil on the person's own.
    public var authorName: String?
    /// Who the author is: a person, a Duck, Squeak (the Room) or the owner; nil with no author, and on a pond member's
    /// message from before the host said (a person).
    public var authorKind: ChatAuthorKind?

    public init(
        id: String, role: MessageRole, text: String, at: Date? = nil, turnId: String? = nil,
        clientId: UUID? = nil, state: MessageState? = nil, inReplyTo: UUID? = nil, cursor: String? = nil, steered: Bool? = nil,
        authorName: String? = nil, authorKind: ChatAuthorKind? = nil
    ) {
        self.authorName = authorName
        self.authorKind = authorKind
        self.steered = steered
        self.id = id
        self.role = role
        self.text = text
        self.at = at
        self.turnId = turnId
        self.clientId = clientId
        self.state = state
        self.inReplyTo = inReplyTo
        self.cursor = cursor
    }
}

public struct ActivityStep: Hashable, Codable, Sendable {
    public var kind: String
    public var text: String
    public var at: Date?
    /// The tool call's id when the host has one (a native chat's `tool_use` id): what its output or diff is filed under.
    public var toolId: String?
    /// What opens under the row (output, diff, a subagent's steps, a Squeak note, a progress tracker), when the
    /// source holds it. Only a native chat's steps carry one; it is never sent or decoded.
    public var detail: ToolDetail?

    enum CodingKeys: String, CodingKey { case kind, text, at, toolId }

    public init(kind: String, text: String, at: Date? = nil, toolId: String? = nil, detail: ToolDetail? = nil) {
        self.kind = kind
        self.text = text
        self.at = at
        self.toolId = toolId
        self.detail = detail
    }
}

public enum SendResult: Hashable, Sendable {
    case accepted(via: String, delivery: Delivery? = nil, note: String? = nil)
    case refused(reason: String)
    /// Timeout or connection drop after the request was written.
    case uncertain(reason: String)
    /// Failed before anything was written.
    case notSent(reason: String)

    public var messageState: MessageState {
        switch self {
        case .accepted(let via, let delivery, let note): .accepted(via: via, delivery: delivery, note: note)
        case .refused(let r): .refused(reason: r)
        case .uncertain(let r): .uncertain(reason: r)
        case .notSent(let r): .notSent(reason: r)
        }
    }
}

public enum ConnectionStatus: Hashable, Sendable {
    case connected
    case daemonDown
    case tokenMissing
    case degraded(String)
}

extension ConnectionStatus {
    /// The reasons that mean "will not heal by itself / nothing is listening", as `degraded` reasons.
    public static let hostDownReason = "Squeak's session host isn't running"
    public static let tokenRejectedReason = "Squeak rejected the access token"

    /// Whether a chat on this service must read as offline (composer parked, replies held). A service that is up but
    /// slow or answering oddly (a timeout while the host is busy with git) is `degraded` and stays usable: the send
    /// itself reports a real failure. Only a missing service, token or access blocks.
    public var blocksReplies: Bool {
        switch self {
        case .connected: false
        case .daemonDown, .tokenMissing: true
        case .degraded(let reason): reason == Self.hostDownReason || reason == Self.tokenRejectedReason
        }
    }
}

public struct AdapterHealth: Hashable, Sendable {
    public var adapterId: String
    public var status: ConnectionStatus
    public var lastSyncedAt: Date?

    public init(adapterId: String, status: ConnectionStatus, lastSyncedAt: Date? = nil) {
        self.adapterId = adapterId
        self.status = status
        self.lastSyncedAt = lastSyncedAt
    }
}

public enum AdapterError: Error, Equatable, Sendable {
    case daemonDown
    case tokenMissing
    case tokenRejected
    case http(Int)
    case badResponse(String)
    case timedOut
}

/// Who wrote a chat item (21.8): a field the host sends, never words in the text.
public enum ChatAuthorKind: String, Sendable, Hashable, Codable { case person, duck, room, owner }

/// The author chip over a message: the name from the `author` field and which kind of sender it is, so a person, a Duck
/// and Squeak itself read differently. A message with no author has no chip (it is the owner's, or the Duck's own).
public struct AuthorChip: Sendable, Equatable {
    public var name: String
    public var kind: ChatAuthorKind
    public init(name: String, kind: ChatAuthorKind) { self.name = name; self.kind = kind }

    /// The small word after a Duck's or Squeak's name; a person is only their name.
    public var tag: String? {
        switch kind { case .duck: "Duck"; case .room: "Squeak"; case .person, .owner: nil }
    }
    public var accessibilityLabel: String { "From \(name)" + (tag.map { ", \($0)" } ?? "") }

    public static func of(_ m: ChatMessage) -> AuthorChip? {
        guard let name = m.authorName, !name.isEmpty else { return nil }
        return AuthorChip(name: name, kind: m.authorKind ?? .person)
    }
}
