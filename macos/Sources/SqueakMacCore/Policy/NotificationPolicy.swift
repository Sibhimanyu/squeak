import Foundation

public enum NotificationKind: String, Codable, Sendable, Hashable {
    /// Waiting on a tool approval, or on the human in a way the source cannot name.
    case blocked
    /// Asking a question (AskUserQuestion), with or without options.
    case question
    /// Has a plan for the human to review (ExitPlanMode).
    case plan
    case finished, error
}

/// What to tell the user. The body names the session and the event; `detail`
/// carries what the agent is asking, shown only when session names are on.
public struct NotificationEvent: Sendable, Hashable {
    public var key: SessionKey
    public var kind: NotificationKind
    public var title: String
    public var body: String
    /// The agent's question, for a `.question`. Session content: shown only by opt-in.
    public var detail: String?
    /// Stable identity of this one event, set when the detector is told the time. Nil in tests that
    /// do not care; a notification without one carries no event context.
    public var id: String?
    public var at: Date?
    /// The chat's name, for the notification's subtitle. Session content: shown only by opt-in.
    public var label: String?

    public init(
        key: SessionKey, kind: NotificationKind, title: String, body: String, detail: String? = nil,
        id: String? = nil, at: Date? = nil, label: String? = nil
    ) {
        self.key = key; self.kind = kind; self.title = title; self.body = body; self.detail = detail
        self.id = id; self.at = at; self.label = label
    }

    /// `<session>|<kind>|<epoch ms>`: no session text, only opaque ids and the time.
    public static func eventId(key: SessionKey, kind: NotificationKind, at: Date) -> String {
        "\(key.stringValue)|\(kind.rawValue)|\(Int((at.timeIntervalSince1970 * 1000).rounded()))"
    }
}

public extension NotificationKind {
    /// The chat's state in one or two words: the notification's title, so it reads at a glance.
    var stateTitle: String {
        switch self {
        case .blocked: "Waiting for your approval"
        case .question: "Waiting for your answer"
        case .plan: "Plan ready for your review"
        case .finished: "Finished"
        case .error: "Failed"
        }
    }
}
