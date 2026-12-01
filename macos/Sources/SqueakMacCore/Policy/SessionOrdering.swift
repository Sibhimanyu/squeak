import Foundation

public struct OrderedSessions: Equatable, Sendable {
    public var active: [HostSession]
    public var recent: [HostSession]

    public var flattened: [HostSession] { active + recent }
}

public enum SessionOrdering {
    /// Active first: the daemon says the chat is busy or changed within its one recent window (`chatStatus`); a row with
    /// no `chatStatus` (not ruled on yet) is not active.
    public static func isActive(_ s: HostSession) -> Bool {
        guard let status = s.chatStatus else { return false }
        return status.busy || status.recent
    }

    public static func order(_ sessions: [HostSession]) -> OrderedSessions {
        let (a, r) = (sessions.filter(isActive), sessions.filter { !isActive($0) })
        return OrderedSessions(active: a.sorted(by: before), recent: r.sorted(by: before))
    }

    /// Newest first; unknown times last; ties broken by key so the order is stable.
    static func before(_ x: HostSession, _ y: HostSession) -> Bool {
        switch (x.lastActivityAt, y.lastActivityAt) {
        case let (a?, b?) where a != b: return a > b
        case (nil, .some): return false
        case (.some, nil): return true
        default: return x.key.stringValue < y.key.stringValue
        }
    }
}
