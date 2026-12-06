import Foundation

// The Stage's bottom bar, decided here so a test can pin it and the view only places it (DESIGN.md: surfaces decide nothing).

/// The question, approval or result a Duck is holding, taken from its latest work card. It reuses the card's own sections and
/// `Button` values, so pressing one goes through the card's existing press path (`work.act(card.target(for:), action)`).
public enum StageMoment: Sendable, Equatable {
    case question(WorkCardPresentation.Question)
    case approval(WorkCardPresentation.Approval)
    case result(WorkCardPresentation.Result)

    /// The "128 passed" pill a result carries when the card's result has a test count; nil when it is unknown (and for any other moment).
    public struct TestsPill: Sendable, Equatable {
        public var text: String
        public var failed: Bool
    }

    public var testsPill: TestsPill? {
        guard case .result(let r) = self, let text = r.tests, !text.isEmpty else { return nil }
        return TestsPill(text: text, failed: r.testsFailed)
    }

    /// The buttons to draw, in order (a question's options, Allow once and Deny, Ship it and the rest).
    public var buttons: [WorkCardPresentation.Button] {
        switch self {
        case .question(let q): q.options
        case .approval(let a): a.buttons
        case .result(let r): r.buttons
        }
    }

    /// The moment a card shows right now: its question, approval or result section, whichever is there and still has something to
    /// press (an answered question or a settled result, which only offers Open PR, is history, not a moment). Failures and live steps are not moments here.
    public init?(_ presentation: WorkCardPresentation?) {
        guard let presentation else { return nil }
        for section in presentation.sections {
            switch section {
            case .question(let q) where !q.options.isEmpty || q.freeText: self = .question(q); return
            case .approval(let a) where !a.buttons.isEmpty: self = .approval(a); return
            case .result(let r) where r.buttons.contains(where: { if case .openURL = $0.kind { false } else { true } }): self = .result(r); return
            default: continue
            }
        }
        return nil
    }
}

/// What the bar draws.
public struct StageBarPlan: Sendable, Equatable {
    /// The one line a reply is clipped to.
    public static let replyLimit = 120

    public var duckName: String
    /// The pixel glyph animates only while the Duck works; an idle Duck shows no icon.
    public var showsGlyph: Bool
    /// What follows the Duck's name on the bar, in the mock's words: "now: Running the tests" while working, "waiting for you" on a
    /// question, "waiting for your OK" on an approval, "PR #214 is ready" on a result, the card's outcome once it is settled
    /// ("PR #214 merged"), "ready" otherwise.
    public var liveLine: String
    /// The Stage header's short status: "Pip working", "Pip needs you", "Pip finished" or "Pip ready".
    public var headerLine: String
    /// The keycap of the chat hint in the header ("\u{2318}\u{2191}") and the word after it ("chat").
    public var chatKeycap: String
    public static let chatHint = "chat"
    /// The Duck's last reply, one line, clipped; nil when there is none.
    public var lastReply: String?
    /// "Chat ⌘↑" with the drawer closed, "Collapse ⌘↓" with it open (the accessibility label of the bar's chat button).
    public var chatAffordance: String
    /// The word on the bar's chat button, before its `StageKeycap`: "Chat", or "Collapse" with the drawer open.
    public var chatWord: String
    public var moment: StageMoment?

    /// - Parameters:
    ///   - currentStep: the step the Duck is on; nil falls back to the card's live step.
    ///   - statusWords: the words shown while working when no step is known (`WorkCardPresentation.statusWord`).
    ///   - lastReply: the Duck's last message, any length or lines.
    ///   - card: the Duck's latest work card, for its moment.
    ///   - outcome: the card's outcome text ("PR #214 merged", "Failed: ..."); drawn once the card is `settled`.
    ///   - settled: nothing is left to decide on the card (`WorkCardPresentation.isSettled`).
    public init(
        duckName: String, working: Bool, currentStep: String? = nil, statusWords: String, lastReply: String? = nil,
        drawer: StageDrawer, card: WorkCardPresentation? = nil, outcome: String? = nil, settled: Bool = false
    ) {
        let name = duckName.trimmingCharacters(in: .whitespacesAndNewlines)
        self.duckName = name.isEmpty ? "Duck" : name
        showsGlyph = working
        moment = StageMoment(card)
        if working {
            let step = (currentStep ?? StageBarPlan.liveStep(card))?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            liveLine = step.isEmpty ? statusWords : "now: " + step
        } else {
            liveLine = StageBarPlan.restingLine(moment: moment, card: card, outcome: outcome, settled: settled)
        }
        headerLine = self.duckName + " " + StageBarPlan.headerWord(working: working, moment: moment, card: card, settled: settled)
        self.lastReply = lastReply.flatMap(StageBarPlan.oneLine)
        let open = ShortcutRegistry.keycap(.stageChatOpen) ?? "\u{2318}\u{2191}"
        let close = ShortcutRegistry.keycap(.stageChatClose) ?? "\u{2318}\u{2193}"
        chatAffordance = drawer.isOpen ? "Collapse \(close)" : "Chat \(open)"
        chatWord = drawer.isOpen ? "Collapse" : "Chat"
        chatKeycap = drawer.isOpen ? close : open
    }

    /// The line of a Duck that is not working: its outcome once settled, else what it waits for, else "ready".
    static func restingLine(moment: StageMoment?, card: WorkCardPresentation?, outcome: String?, settled: Bool) -> String {
        if settled, let line = outcome.flatMap(oneLine) { return line }
        switch moment {
        case .question: return "waiting for you"
        case .approval: return "waiting for your OK"
        case .result(let r): return r.prLabel.map { "PR \($0) is ready" } ?? "waiting for you"
        case nil: break
        }
        switch card?.mark {
        case .asking: return "waiting for you"
        case .failed: return "failed"
        default: return "ready"
        }
    }

    private static func headerWord(working: Bool, moment: StageMoment?, card: WorkCardPresentation?, settled: Bool) -> String {
        if working { return "working" }
        if moment != nil || card?.mark == .asking { return "needs you" }
        if card?.mark == .failed { return "failed" }
        if settled || card?.mark == .done { return "finished" }
        return "ready"
    }

    private static func liveStep(_ card: WorkCardPresentation?) -> String? {
        for case .liveStep(let step) in card?.sections ?? [] { return step }
        return nil
    }

    /// The first non-empty line with its spaces folded, clipped to `replyLimit` with an ellipsis; nil when nothing is left.
    public static func oneLine(_ text: String) -> String? {
        guard let line = text.split(whereSeparator: \.isNewline).map({ $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }).first(where: { !$0.isEmpty })
        else { return nil }
        guard line.count > replyLimit else { return line }
        return String(line.prefix(replyLimit - 1)).trimmingCharacters(in: .whitespaces) + "\u{2026}"
    }
}

/// The path the bar's top line shows: the Pond, the Duck when there is one, then what the work is.
public struct StageBreadcrumb: Sendable, Equatable {
    public var pondName: String
    public var duckName: String?
    public var itemTitle: String

    public init(pondName: String, duckName: String? = nil, work: StageWork) {
        self.pondName = pondName
        let duck = duckName?.trimmingCharacters(in: .whitespacesAndNewlines)
        self.duckName = (duck?.isEmpty ?? true) ? nil : duck
        itemTitle = StageBreadcrumb.title(of: work)
    }

    /// Pond, Duck, item in order.
    public var segments: [String] { [pondName] + (duckName.map { [$0] } ?? []) + [itemTitle] }

    /// "squeak \u{203A} Pip \u{203A} Changes \u{00B7} auth.ts".
    public var text: String { segments.joined(separator: " \u{203A} ") }

    /// A file's name, "Changes" or "Changes \u{00B7} <file>", a tool's title.
    public static func title(of work: StageWork) -> String {
        switch work {
        case .artifact(_, let path), .file(_, let path): name(path)
        case .changes(_, let path, _): path.map { "Changes \u{00B7} " + name($0) } ?? "Changes"
        case .tool(let tool): tool.title
        }
    }

    private static func name(_ path: String) -> String {
        let last = (path as NSString).lastPathComponent
        return last.isEmpty ? path : last
    }
}
