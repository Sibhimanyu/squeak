import Foundation

// What the menu-bar panel's Chats tab draws for each row, decided here so the view only draws. The panel has no prompt
// or text box: a waiting chat answers through its option buttons, Allow once or Deny, and anything that needs words opens
// the chat. The daemon's `/state.deskGlance` supplies the reason a chat waits and the Rooms with something unread.

/// How one chat row on the Chats tab is drawn.
public enum PopupRowKind: Equatable, Sendable {
    /// An ordinary chat: opens in the panel.
    case chat
    /// A chat that keeps retrying: its row plus the Stop retrying card.
    case loop
    /// A chat waiting on an answer: its options expand in place.
    case ask
    /// A chat waiting on a tool approval: Allow once and Deny in place.
    case approval
}

public enum PopupHomePlan {
    /// Looping wins, then a waiting chat (an approval when the daemon says so), else a plain chat.
    public static func rowKind(isLooping: Bool, isWaiting: Bool, glanceReason: String?) -> PopupRowKind {
        if isLooping { return .loop }
        guard isWaiting else { return .chat }
        return glanceReason == "approval" ? .approval : .ask
    }

    /// The daemon's reason a chat is in Needs you, by the chat's daemon key; nil when it is not listed.
    public static func glanceReason(for hostSessionId: String, in needsYou: [DeskGlanceState.NeedsYou]) -> String? {
        needsYou.first { $0.key == hostSessionId }?.reason
    }

    /// The Rooms rows: only those with something unread or a mention, in the daemon's order.
    public static func rooms(_ rooms: [DeskGlanceState.Room]) -> [DeskGlanceState.Room] {
        rooms.filter { $0.unread > 0 || $0.mentions > 0 }
    }
}
