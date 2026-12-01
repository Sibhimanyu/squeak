import Foundation

// 05.18: what a Squeak chat's history model decides, apart from the host calls (`SqueakMac/HistoryViews.swift`). The words
// and the restore rules stay in `NativeHistory`; this is the turn list's bookkeeping and the data the rows pass around.

/// The restore confirm: which chat (host id) and which message's turn to put the files back to.
public struct RestoreAsk: Identifiable, Equatable, Sendable {
    public var id: Int { turn.turn }
    public var hostId: String
    public var turn: NativeTurn
    public init(hostId: String, turn: NativeTurn) { self.hostId = hostId; self.turn = turn }
}

/// What a user message needs to offer its actions.
public struct HistoryHandle: Equatable, Sendable {
    public var session: HostSession
    public var turn: NativeTurn
    /// Why the actions are off right now; nil when they work.
    public var disabled: String?

    public init(session: HostSession, turn: NativeTurn, disabled: String? = nil) {
        self.session = session; self.turn = turn; self.disabled = disabled
    }

    /// What a row draws from it: the chat, the turn and whether the actions are on (not the session's every changing field).
    public static func == (a: HistoryHandle, b: HistoryHandle) -> Bool { a.session.key == b.session.key && a.turn == b.turn && a.disabled == b.disabled }
}

public enum HistoryRules {
    /// The turns of the chat the model holds; any other chat has none yet.
    public static func turns(for id: String?, hostId: String?, turns: [NativeTurn]) -> [NativeTurn] { id == hostId ? turns : [] }

    /// Loading another chat's turns drops the held list and any open edit first.
    public static func switchesHost(current: String?, new: String) -> Bool { current != new }

    /// A read lands only if the model still holds that chat and the rows differ.
    public static func applies(read: [NativeTurn], for id: String, hostId: String?, held: [NativeTurn]) -> Bool { hostId == id && read != held }

    /// Fork, edit and restore each start only when nothing is running (`busy`) and the chat has a host id.
    public static func canStart(hostId: String?, busy: Bool) -> Bool { hostId != nil && !busy }
}
