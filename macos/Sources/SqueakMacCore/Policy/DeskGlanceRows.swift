import Foundation

// The pure rules behind the desk popout (spec 27, slices 27.3 and 27.12). The data comes from `/state.deskGlance`; this
// file only turns a row and the chat's open request into what the row offers, so the view draws and decides nothing.

/// What a Needs-you row can do inline. Anything the popout cannot answer safely sends the person to the Duck's chat.
public enum DeskAnswerPlan: Equatable, Sendable {
    /// A question: its words, the options to press (empty: a written answer only), and the open request that takes the
    /// answer (nil: the chat asked in plain words, so the answer is a message in the chat).
    case question(text: String, options: [String], requestId: String?)
    /// A tool approval: what it asks to do, a line of detail, and the request Allow once and Deny answer.
    case approval(heading: String, detail: String?, requestId: String)
    /// Plans, several questions, multi-select, failures and stalls: answered in the chat.
    case openChat
}

public enum DeskAnswers {
    /// The row's inline answer. `requests` are the chat's open requests (the host's own list); `reason` and `ask` come from
    /// the daemon's row.
    public static func plan(reason: String, ask: String?, requests: [NativeRequest], agent: String, now: Date = Date()) -> DeskAnswerPlan {
        let card = NativeCards.card(for: requests, agent: agent, now: now)
        switch reason {
        case "question":
            if let card, card.kind == .question {
                guard card.questionModels.count == 1, !card.multiSelect, let q = card.questionModels.first else { return .openChat }
                return .question(text: q.question, options: q.options.map(\.title), requestId: card.id)
            }
            if card == nil, let ask = clean(ask) { return .question(text: ask, options: [], requestId: nil) }
            return .openChat
        case "approval":
            guard let card, card.kind == .approval, let m = card.approval else { return .openChat }
            return .approval(heading: m.heading, detail: m.command ?? m.target ?? m.reason, requestId: card.id)
        default:
            return .openChat
        }
    }

    /// The `answers` the host reads for a question the agent asked with its question tool: the question's words to the answer.
    public static func answers(question: String, answer: String) -> NativeJSON {
        .object([question: .string(answer)])
    }

    private static func clean(_ s: String?) -> String? {
        guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }
}

/// The sentence a Needs-you row says when the Duck asked nothing in words (a failure, a stall, an access request).
public enum DeskNeedsYouWords {
    public static func line(reason: String) -> String {
        switch reason {
        case "approval": "Waiting for your approval"
        case "plan": "Has a plan for you to review"
        case "looping": "Keeps retrying the same thing"
        case "stalled": "Has stopped making progress"
        case "failed": "Stopped with an error"
        case "access": "Is asking for access"
        default: "Has a question for you"
        }
    }
}

/// The popout header's one line: "3 need you · 3 working".
public enum DeskGlanceHeadline {
    public static func text(needsYou: Int, working: Int) -> String {
        var parts: [String] = []
        if needsYou > 0 { parts.append(needsYou == 1 ? "1 needs you" : "\(needsYou) need you") }
        if working > 0 { parts.append("\(working) working") }
        return parts.isEmpty ? "All quiet" : parts.joined(separator: " · ")
    }
}

extension DeskGlanceState {
    /// How many Ducks are working across every Pond.
    public var workingCount: Int { working.reduce(0) { $0 + $1.ducks.count } }
    /// The header's line.
    public var headline: String { DeskGlanceHeadline.text(needsYou: needsYou.count, working: workingCount) }
}

/// The ⋯ menu's usage meter: the 5-hour window, read-only (detail stays in Settings).
public struct DeskUsageMeter: Equatable, Sendable {
    public var title: String
    public var fraction: Double
    public var line: String

    /// Claude's window when it has one, else Codex's; nil when neither has been seen. A window that has reset since the
    /// reading reads 0%.
    public static func of(_ usage: UsageSnapshot?, now: Date = Date()) -> DeskUsageMeter? {
        guard let w = usage?.claude?.fiveHour ?? usage?.codex?.fiveHour else { return nil }
        if UsageFormat.hasReset(w.resetsAt, now: now) {
            return DeskUsageMeter(title: "5-hour window", fraction: 0, line: "Reset")
        }
        let resets = UsageFormat.resets(w.resetsAt, now: now)
        return DeskUsageMeter(title: "5-hour window", fraction: UsageFormat.fraction(w.usedPercent),
                              line: resets.isEmpty ? UsageFormat.used(w.usedPercent) : "\(UsageFormat.used(w.usedPercent)) · \(resets)")
    }
}

/// 27.12: a Needs-you row opens the Duck's chat with its question pinned above the composer.
public enum NeedsYouPin {
    /// The words to pin when a row opens the chat: the question or plan the Duck closed on. Failures, stalls and loops
    /// carry no question, so nothing is pinned for them.
    public static func textOnOpen(reason: String, ask: String?) -> String? {
        guard ["question", "plan", "approval"].contains(reason),
              let t = ask?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }

    /// Whether the pinned line shows now: only while the chat still waits, and never beside a card that already pins the
    /// request (a live approval, plan or question card sits above the composer by itself).
    public static func visibleText(pinned: String?, hasLiveCard: Bool, stillWaiting: Bool) -> String? {
        guard let pinned, !hasLiveCard, stillWaiting else { return nil }
        return pinned
    }
}
