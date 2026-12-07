import Foundation

/// What the line under your own message says (DESIGN.md §9; mock 2026-11-30 section 5). Decided here, drawn by the view.
public enum RoomSendState: Equatable, Sendable {
    /// Delivered: no line.
    case sent
    /// On its way: "Sending…".
    case sending
    /// A Member's message the Owner's Mac has not answered: "Waiting for <Owner>'s Mac".
    case waitingForOwner
    /// The post failed: "Not sent" and Retry.
    case failed
}

public enum RoomSending {
    /// A Member's message still unanswered after this long reads as waiting even if nothing said the Owner's Mac is away
    /// (the Mac may have dropped off without telling the cloud).
    public static let waitingAfter: TimeInterval = 60

    /// `ageSeconds`: how long ago the message was typed. `ownerReachable`: false once the Owner's Mac is known to be away.
    /// An Owner's own message goes to this Mac's host, so it is only ever sending, sent or failed.
    public static func decide(pending: Bool, failed: Bool, ageSeconds: TimeInterval, ownerReachable: Bool, member: Bool) -> RoomSendState {
        if failed { return .failed }
        guard pending else { return .sent }
        if member, !ownerReachable || ageSeconds >= waitingAfter { return .waitingForOwner }
        return .sending
    }

    /// The words under the message; nil when sent.
    public static func words(_ state: RoomSendState, ownerName: String?) -> String? {
        switch state {
        case .sent: nil
        case .sending: RoomCopy.sending
        case .waitingForOwner: RoomCopy.waitingForMac(ownerName)
        case .failed: RoomCopy.notSent
        }
    }

    /// The smallest type a readable or pressable line may use (DESIGN.md §4.2).
    public static let minFontSize: Double = 12
}

/// The jump-to-latest button (mock 2026-11-30 section 5, "Jump to latest, scrolled up").
public enum RoomJump {
    public struct Plan: Equatable, Sendable {
        public var label: String
        public var count: Int
    }

    /// The pill shows while the feed is scrolled off the bottom AND something newer than what the person has seen has arrived
    /// (`AttentionView.jumpPillVisible`). The count is the daemon's unread: "3 new messages", "1 new message", else "Jump to latest".
    public static func plan(atBottom: Bool, view: AttentionView?, latestSeq: Int? = nil) -> Plan? {
        let latest = max(latestSeq ?? 0, view?.latestSeq ?? 0)
        guard AttentionView.jumpPillVisible(atBottom: atBottom, latestSeq: latest, seenSeq: view?.readUpTo ?? latest) else { return nil }
        let n = max(0, view?.unread ?? 0)
        switch n {
        case 0: return Plan(label: RoomCopy.jumpToLatest, count: 0)
        case 1: return Plan(label: "1 new message", count: 1)
        default: return Plan(label: "\(n) new messages", count: n)
        }
    }
}

/// The unread divider's colours (hex): `done` is the unread token, so line and "3 new" both use it. WCAG 2: text at least
/// 4.5:1, the line at least 3:1 on the window and card grounds (DESIGN.md §3.4); `RoomSendingTests` measures both themes.
public enum RoomUnreadStyle {
    public static func hex(dark: Bool) -> UInt32 { dark ? Tokens.Dark.done : Tokens.Light.done }
    public static let minTextContrast = 4.5
    public static let minLineContrast = 3.0
}
