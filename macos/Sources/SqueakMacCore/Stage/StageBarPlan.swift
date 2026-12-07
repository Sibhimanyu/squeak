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
        guard let now = card?.now else { return nil }
        return [now.verb, now.code].compactMap { $0 }.joined(separator: " ")
    }

    /// The first non-empty line with its spaces folded, clipped to `replyLimit` with an ellipsis; nil when nothing is left.
    public static func oneLine(_ text: String) -> String? {
        guard let line = text.split(whereSeparator: \.isNewline).map({ $0.split(whereSeparator: \.isWhitespace).joined(separator: " ") }).first(where: { !$0.isEmpty })
        else { return nil }
        guard line.count > replyLimit else { return line }
        return String(line.prefix(replyLimit - 1)).trimmingCharacters(in: .whitespaces) + "\u{2026}"
    }
}

/// Whose a work is: the whole Pond's, or one Duck's. The breadcrumb names the Duck only for the second.
public enum StageWorkScope: Sendable, Equatable {
    case pond, duck
}

extension StageWork {
    /// A Duck's changes are the Duck's; a file under a Stream's folder (not the Pond's own) is the Duck's. Artifacts, Memory, Terminal,
    /// Tasks, People, Files and Changes lists, and the Pond's own files belong to the Pond.
    public func scope(pondRoot: String? = nil) -> StageWorkScope {
        switch self {
        case .changes: .duck
        case .file(let root, _): pondRoot.map { $0 != root } == true ? .duck : .pond
        case .artifact, .tool, .stream: .pond
        }
    }
}

/// The path the bar's top line shows: the Pond, the Duck only when the work is that Duck's, then what the work is.
public struct StageBreadcrumb: Sendable, Equatable {
    public var pondName: String
    public var duckName: String?
    public var itemTitle: String

    /// `duckName` is the Duck the Stage's bar is for; it appears only when the work is the Duck's (`StageWork.scope`), so Memory is
    /// "Pond / Memory", never "Bean / Memory".
    public init(pondName: String, duckName: String? = nil, work: StageWork, pondRoot: String? = nil) {
        self.pondName = pondName
        let duck = duckName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let named = (duck?.isEmpty ?? true) ? nil : duck
        self.duckName = work.scope(pondRoot: pondRoot) == .duck ? named : nil
        itemTitle = StageBreadcrumb.title(of: work)
    }

    /// Pond, Duck, item in order.
    public var segments: [String] { [pondName] + (duckName.map { [$0] } ?? []) + [itemTitle] }

    /// "squeak \u{203A} Pip \u{203A} Changes \u{00B7} auth.ts".
    public var text: String { segments.joined(separator: " \u{203A} ") }

    /// A file's name, "Changes" or "Changes \u{00B7} <file>", a tool's title.
    public static func title(of work: StageWork) -> String {
        switch work {
        case .artifact(_, let path): name(path)
        case .file(let root, let path): relative(path, to: root) ?? name(path)
        case .changes(_, let path, _): path.map { "Changes \u{00B7} " + name($0) } ?? "Changes"
        case .tool(let tool): tool.title
        case .stream(_, _, let name): name
        }
    }

    /// A file's path under the folder it was opened from; nil when it is outside it.
    private static func relative(_ path: String, to root: String) -> String? {
        guard path.hasPrefix("/") else { return path }
        guard !root.isEmpty else { return nil }
        let base = root.hasSuffix("/") ? root : root + "/"
        return path.hasPrefix(base) ? String(path.dropFirst(base.count)) : nil
    }

    private static func name(_ path: String) -> String {
        let last = (path as NSString).lastPathComponent
        return last.isEmpty ? path : last
    }
}

/// Where an expanded view is drawn, for its header.
public enum ExpandedHost: Sendable, Equatable {
    case stage, popout, tab
}

/// What the header of every expanded view (the Stage's work, a toolbar popout) offers. One rule for all of them: "Open as tab" is a
/// visible icon next to the ellipsis menu (and stays in the menu), hidden only when the view already is a tab.
public struct ExpandedHeaderPlan: Sendable, Equatable {
    /// The tab "Open as tab" pins; nil when this view has none.
    public var pinItem: TabItem?
    public var showsOpenAsTab: Bool

    public init(pinItem: TabItem?, host: ExpandedHost, alreadyTab: Bool = false) {
        self.pinItem = pinItem
        showsOpenAsTab = pinItem != nil && host != .tab && !alreadyTab
    }

    public init(work: StageWork, host: ExpandedHost, alreadyTab: Bool = false) {
        self.init(pinItem: work.pinItem, host: host, alreadyTab: alreadyTab)
    }

    public init(tool: RailTool, host: ExpandedHost, alreadyTab: Bool = false) {
        self.init(work: .tool(tool), host: host, alreadyTab: alreadyTab)
    }
}

extension StageWork {
    /// What "Open as tab" pins: the work's tab, or for Tasks and People (no Stage view) the tool's own tab.
    public var pinItem: TabItem? {
        if let tabItem { return tabItem }
        if case .tool(let tool) = self { return .tool(tool) }
        return nil
    }
}
