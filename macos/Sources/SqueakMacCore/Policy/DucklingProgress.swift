import Foundation

/// What a running subagent's row says about its progress: the host's `currentStep`, `stepCount` and `lastUpdateAt`
/// as text, and whether the last update is old enough to turn amber. Pure, with `now` injected, so the row only draws it.
public struct DucklingProgress: Equatable, Sendable {
    /// No update for longer than this and "last update" turns amber.
    public static let staleAfter: TimeInterval = 60

    public var stepText: String
    public var countText: String?
    /// "last update 4s ago"; nil when the host sent no time.
    public var ageText: String?
    public var isStale: Bool

    /// Nil for anything but a running subagent that has taken a step (a command, a finished one, one the host gave no step for).
    public static func make(_ d: Duckling, now: Date) -> DucklingProgress? {
        guard d.kind == .agent, !d.isWait, d.status == .running, let step = d.currentStep, !step.isEmpty else { return nil }
        let age = d.lastUpdateAt.map { max(0, now.timeIntervalSince($0)) }
        return DucklingProgress(
            stepText: step,
            countText: d.stepCount.map { "\($0) \($0 == 1 ? "step" : "steps")" },
            ageText: age.map { "last update \(ago($0))" },
            isStale: age.map { $0 > staleAfter } ?? false)
    }

    /// Whether the row has an age to keep current: only a running subagent that has taken a step. Anything else draws nothing and
    /// must not wake the view every second (the age line is mounted in a ticking TimelineView only while this holds).
    public static func ticks(_ d: Duckling) -> Bool { make(d, now: Date())?.ageText != nil }

    /// "4s ago", "2m ago", "1h ago".
    static func ago(_ seconds: TimeInterval) -> String {
        let s = Int(seconds)
        if s < 60 { return "\(s)s ago" }
        if s < 3600 { return "\(s / 60)m ago" }
        return "\(s / 3600)h ago"
    }

    /// One line of the expanded list. The list is append-only, so a step's ordinal is its id: a poll that adds a step
    /// leaves every earlier row as it was.
    public struct Row: Equatable, Identifiable, Sendable {
        public var id: String
        public var text: String
        /// The latest step: the one the row above says it is on.
        public var isCurrent: Bool
    }

    public static func rows(from steps: [ActivityStep]) -> [Row] {
        steps.enumerated().map { Row(id: String($0.offset), text: $0.element.text, isCurrent: $0.offset == steps.count - 1) }
    }
}
