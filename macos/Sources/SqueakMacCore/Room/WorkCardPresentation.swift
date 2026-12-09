import Foundation

// Room v3: what a work card draws, decided here so a test can pin it and the view only places it (DESIGN.md: surfaces decide
// nothing). Sections per status and moment, the buttons with their in-flight state, the status words, the elapsed clock and the
// decision stamps ("Asha chose Wait for #214 · 9:33").

public struct WorkCardPresentation: Sendable, Equatable {
    public enum Mark: Sendable, Equatable {
        /// The one animated mark: only while the Duck works.
        case working
        case waiting, asking, failed, done
        public var animates: Bool { self == .working }
    }

    public struct Button: Sendable, Equatable, Identifiable {
        public enum Role: Sendable, Equatable { case primary, secondary, quiet, deny }
        public enum Kind: Sendable, Equatable {
            case act(RoomTaskAction)
            /// `NSWorkspace.open`; only offered with a URL.
            case openURL(String)
            case openChat(sessionId: String)
            /// Opens the words field; sending it is `.changes(text:)`.
            case askChanges
        }
        public enum State: Sendable, Equatable {
            case idle
            /// Pressed and not yet answered: the button reads as working and does nothing more.
            case inFlight
            /// Another press is in flight: nothing else can be pressed meanwhile.
            case disabled
        }
        public var id: String
        public var title: String
        public var role: Role
        public var kind: Kind
        public var state: State
        public var isEnabled: Bool { state == .idle }
    }

    /// Who decided and the line that says so ("Asha chose Wait for #214 \u{00B7} 9:33").
    public struct Stamp: Sendable, Equatable {
        public var text: String
        public var byId: String
        public var byName: String
    }

    public struct Question: Sendable, Equatable {
        /// "Hazel asks".
        public var needLine: String
        public var text: String
        public var options: [Button]
        /// The index in `options` the Duck recommends (the daemon's `need.recommended`), at most one; nil when it names none.
        public var recommended: Int?
        /// The words field under the options (only while the question is open).
        public var freeText: Bool
        public var freeTextState: Button.State
        public var requestId: String
        public var stamp: Stamp?
    }

    public struct Approval: Sendable, Equatable {
        /// "Bean wants to run a command".
        public var needLine: String
        public var command: String?
        /// The Duck's one line of why (the daemon's `need.why`); nil when it gave none.
        public var why: String?
        public var buttons: [Button]
        public var stamp: Stamp?
    }

    public struct Result: Sendable, Equatable {
        /// "#214"; nil when the result has no PR.
        public var prLabel: String?
        public var prState: String?
        public var diffstat: String?
        public var tests: String?
        public var testsFailed: Bool
        public var release: String?
        public var summary: String?
        public var buttons: [Button]
        public var stamp: Stamp?
        /// Canvases, screenshots and designs the Duck made: chips with a thumbnail, each opening the artifact tab (never drawn in the card).
        public var artifacts: [WorkArtifact] = []
    }

    public struct Failure: Sendable, Equatable {
        public var title: String
        public var detail: String
        public var log: String?
        public var buttons: [Button]
        public var hint: String?
        public var stamp: Stamp?
    }

    public enum Section: Sendable, Equatable {
        case files([WorkFile])
        case steer(Stamp)
        case question(Question)
        case approval(Approval)
        case result(Result)
        case failure(Failure)
    }

    /// "now: reading `lib/fees.ts`": the step the Duck is on (a verb and the file or command it names).
    public struct NowLine: Sendable, Equatable {
        public var verb: String
        public var code: String?
    }

    /// The Ducklings line: "4 ducklings", each by name with a tick once done, and "2 of 4 done". While the Task waits on a person
    /// the names give way to "paused while you decide".
    public struct DucklingsLine: Sendable, Equatable {
        public struct Item: Sendable, Equatable, Identifiable {
            public var id: Int
            public var name: String
            public var state: Work.Duckling.State
            public var done: Bool { state == .done }
        }
        public var countText: String
        public var items: [Item]
        public var paused: Bool
        public var doneText: String
        public static let pausedText = "paused while you decide"

        /// The line for these Ducklings; nil when there are none. The counts are the daemon's when it sent them.
        public static func make(_ ducklings: [Work.Duckling], total: Int? = nil, done: Int? = nil, paused: Bool = false) -> DucklingsLine? {
            let count = total ?? ducklings.count
            guard count > 0 else { return nil }
            let finished = done ?? ducklings.filter { $0.state == .done }.count
            return DucklingsLine(
                countText: "\(count) \(count == 1 ? "duckling" : "ducklings")",
                items: ducklings.enumerated().map { Item(id: $0.offset, name: $0.element.name, state: $0.element.state) },
                paused: paused, doneText: "\(finished) of \(count) done")
        }
    }

    /// One sub-Task of a split card as a compact line: the live step while working, the outcome once settled, "N steps".
    public struct ChildLine: Sendable, Equatable, Identifiable {
        public var id: String
        public var duckName: String
        public var title: String
        public var mark: Mark
        public var statusWord: String
        /// The live step while working, the outcome once settled; nil otherwise.
        public var detail: String?
        public var steps: String
        /// Nil while no Duck holds the sub-Task: the line is not zoomable.
        public var sessionId: String?
        public var spoken: String
        public var zoomable: Bool { sessionId != nil }
    }

    /// The sub-Tasks of a split card, in order.
    public var children: [ChildLine]
    /// The Task the buttons act on: the child the open moment belongs to, else the card's own.
    public var actTaskId: String
    public var statusWord: String
    public var mark: Mark
    /// "Sibhi asked Pip · 3 steps".
    public var meta: String
    /// Under the title: "Sibhimanyu asked Hazel \u{00B7} New Duck", "... \u{00B7} picked up \u{00B7} last worked 3d ago", or once a question is
    /// answered `... \u{00B7} you chose "Money first"`. Parts that are not known are left out.
    public var routingLine: String
    /// The step the Duck is on; only while it works (a card that waits on a person has no "now").
    public var now: NowLine?
    /// Nil when the Task has no Ducklings.
    public var ducklings: DucklingsLine?
    /// When the work began (ms): the elapsed clock counts from here (`elapsed`).
    public var startedAt: Int64
    /// "Done in" / "Failed after"; nil while the card is open or waiting.
    public var elapsedLead: String?
    /// Amber edge: a person is needed.
    public var edge: Bool
    public var sections: [Section]
    /// A refusal or failure of the last press, inline.
    public var error: String?
    /// A quiet line under the buttons ("Not delivered yet"): a Member's decision the Owner's Mac has not applied in time.
    public var note: String?
    /// The text of the status for assistive tech.
    public var spoken: String

    // MARK: Building

    /// How long a Member's decision keeps its button pressed while the Owner's Mac applies it (seconds).
    public static let memberPressWait: TimeInterval = 20
    public static let notDeliveredNote = "Not delivered yet"

    /// A Member's press waits for the card's next version (which clears the local state); after `memberPressWait` it reads as
    /// pressable again. An Owner's press has no sent time: it waits for the host's answer.
    public static func isPressWaiting(_ local: RoomTaskLocal?, now: Date) -> Bool {
        guard let local, local.pending != nil else { return false }
        guard let at = local.sentAt else { return true }
        return now.timeIntervalSince(at) < memberPressWait
    }

    /// `decision` and `memberView` are a Member's (Member Room v3): a pending decision holds every button (the one pressed reads as
    /// working) and shows its line; a refused or failed one frees them and shows its line as the error; Owner-only Ship it is not
    /// offered to a Member.
    public init(
        _ card: WorkCard, local: RoomTaskLocal? = nil, decision: MemberDecision? = nil, memberView: Bool = false, now: Date = Date(),
        calendar: Calendar = .current, locale: Locale = .current, task: Work.TaskView? = nil
    ) {
        let decisionHeld = decision?.isPending == true
        let waiting = WorkCardPresentation.isPressWaiting(local, now: now) || (decisionHeld && local?.pending != nil)
        let pending = waiting ? local?.pending : nil
        if decisionHeld {
            note = decision?.line ?? "Sent."
        } else {
            note = (local?.notDelivered == true || (local?.pending != nil && !waiting)) ? WorkCardPresentation.notDeliveredNote : nil
        }
        func state(_ action: RoomTaskAction) -> Button.State {
            guard let pending else { return decisionHeld ? .disabled : .idle }
            return pending == action ? .inFlight : .disabled
        }
        let freeTextHeld = decisionHeld
        func stampText(_ d: WorkDecision?, options: [String] = []) -> Stamp? {
            d.map { Stamp(text: WorkCardPresentation.stamp($0, options: options, calendar: calendar, locale: locale), byId: $0.by.id, byName: $0.by.name) }
        }
        children = card.children.map(WorkCardPresentation.childLine)
        actTaskId = card.actTaskId
        statusWord = WorkCardPresentation.statusWord(card.status)
        mark = WorkCardPresentation.mark(card.status)
        meta = WorkCardPresentation.meta(card)
        routingLine = WorkCardPresentation.routing(card, now: now)
        startedAt = card.startedAt
        self.now = card.status == .working && task?.held?.paused != true ? WorkCardPresentation.nowLine(card) : nil
        ducklings = WorkCardPresentation.ducklingsLine(card, task: task, paused: card.status == .asking)
        let need: Work.Need? = card.need ?? task.flatMap { v -> Work.Need? in
            if case .needsYou(let n, _) = v.status { return n }
            return nil
        }
        // Never "Done in 0:00": an ended card with no known time says no time at all.
        elapsedLead = WorkCardPresentation.showsElapsed(card) ? (card.status == .done ? "Done in" : card.status == .failed ? "Failed after" : nil) : nil
        edge = card.status == .asking && (card.moment?.isAsking ?? true)
        error = local?.error ?? decision?.errorLine
        var out: [Section] = []
        if !card.files.isEmpty { out.append(.files(card.files)) }
        let duck = card.duck.name
        // The buttons are the daemon's list (no list: the legacy rules); the Mac draws the ones this person may press.
        let offered = TaskActionItem.drawn(card.actions ?? LegacyTaskActions.of(card: card), memberView: memberView)
        func drawn(_ id: String) -> TaskActionItem? { offered.first { $0.id == id } }
        switch card.moment {
        case .question(let requestId, let text, let options, let freeText, let answered):
            var buttons: [Button] = []
            if answered == nil {
                buttons = options.enumerated().map { i, o in
                    let a = RoomTaskAction.answer(requestId: requestId, choice: o, text: nil)
                    return Button(id: "opt\(i)", title: o, role: .secondary, kind: .act(a), state: state(a))
                }
            }
            var answering = false
            if case .answer = pending { answering = true }
            var recommended: Int?
            if case .question(_, _, _, let r)? = need, let r, buttons.indices.contains(r) { recommended = r }
            out.append(.question(Question(
                needLine: "\(duck) asks", text: text, options: buttons, recommended: recommended, freeText: freeText && answered == nil,
                freeTextState: pending == nil ? (freeTextHeld ? .disabled : .idle) : (answering ? .inFlight : .disabled),
                requestId: requestId, stamp: stampText(answered, options: options))))
        case .approval(let requestId, _, let command, let answered):
            var buttons: [Button] = []
            if answered == nil {
                let allow = RoomTaskAction.allowRequest(requestId: requestId), deny = RoomTaskAction.denyRequest(requestId: requestId)
                buttons = [
                    Button(id: "allow", title: "Allow once", role: .primary, kind: .act(allow), state: state(allow)),
                    Button(id: "deny", title: "Deny", role: .deny, kind: .act(deny), state: state(deny)),
                ]
            }
            var why: String?
            if case .approval(_, _, let w)? = need, !w.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { why = w }
            out.append(.approval(Approval(needLine: "\(duck) wants to run a command", command: command, why: why, buttons: buttons, stamp: stampText(answered))))
        case .result(let pr, let stat, let tests, let release, let summary, let shipped):
            var buttons: [Button] = []
            let url = (pr?.url ?? release?.url) ?? ""
            let settled = shipped != nil || pr?.state == .merged || pr?.state == .closed
            if !url.isEmpty {
                buttons.append(Button(id: "open", title: release != nil && pr == nil ? "Open release" : "Open PR", role: .secondary, kind: .openURL(url), state: .idle))
            }
            if let a = drawn(TaskActionItem.ship) {
                buttons.append(Button(id: "ship", title: a.label, role: .primary, kind: .act(.ship), state: state(.ship)))
            }
            if let a = drawn(TaskActionItem.changes) {
                let busy: Button.State = pending == nil && !decisionHeld ? .idle : .disabled
                buttons.append(Button(id: "changes", title: a.label, role: .secondary, kind: .askChanges, state: busy))
            }
            out.append(.result(Result(
                prLabel: pr.map { "#\($0.number)" }, prState: pr.map { WorkCardPresentation.prWord($0.state) },
                diffstat: stat.map { WorkCardPresentation.diffstat($0) }, tests: tests.map { WorkCardPresentation.testsLine($0) },
                testsFailed: (tests?.failed ?? 0) > 0, release: release?.version, summary: summary, buttons: buttons, stamp: stampText(shipped),
                artifacts: card.artifacts)))
        case .failure(let title, let detail, let log, let retryFrom):
            var buttons: [Button] = []
            if let a = drawn(TaskActionItem.retry) {
                buttons.append(Button(id: "retry", title: a.label, role: .primary, kind: .act(.retry), state: state(.retry)))
            }
            if !card.duck.sessionId.isEmpty {
                buttons.append(Button(id: "chat", title: "Open chat", role: .secondary, kind: .openChat(sessionId: card.duck.sessionId), state: .idle))
            }
            let denied = card.decisions.last.flatMap { $0.kind == .deny ? $0 : nil }
            out.append(.failure(Failure(
                title: title, detail: detail, log: log, buttons: buttons,
                hint: retryFrom.map { "Retries from \($0)" } ?? "Retries from the failed step", stamp: stampText(denied))))
        case nil: break
        }
        // The last steer or retry, while the Duck is on it again.
        if card.status == .working, let last = card.decisions.last, last.kind == .retry || last.kind == .changes {
            if let st = stampText(last) { out.append(.steer(st)) }
        }
        sections = out
        spoken = "\(card.title), \(statusWord), \(meta)"
    }

    // MARK: Card face (WorkState's fields on the card)

    /// "Sibhimanyu asked Hazel \u{00B7} New Duck": who asked, then how the work was routed. A person who is the Duck is never named as
    /// asking it. Once the person answered the Duck's question the routing words give way to `you chose "..."`. Nothing unknown is drawn.
    public static func routing(_ c: WorkCard, now: Date = Date()) -> String {
        var parts: [String] = []
        let who = c.askedBy.name.trimmingCharacters(in: .whitespaces)
        if !who.isEmpty, who.caseInsensitiveCompare(c.duck.name.trimmingCharacters(in: .whitespaces)) != .orderedSame {
            parts.append("\(who) asked \(c.duck.name)")
        }
        if let chose = chose(c) {
            parts.append(chose)
        } else if let r = c.routing {
            switch r.duck {
            case .new: parts.append("New Duck")
            case .existing:
                parts.append("picked up")
                if let at = r.lastWorkedAt, at > 0 { parts.append("last worked \(lastWorked(ms: at, now: now))") }
            case .unknown: break
            }
        } else if c.stepCount > 0 {
            parts.append("\(c.stepCount) \(c.stepCount == 1 ? "step" : "steps")")
        }
        return parts.joined(separator: " \u{00B7} ")
    }

    /// `you chose "Money first"`: the daemon's `routing.chose` (the person's own pick), else an answered question's choice by name.
    static func chose(_ c: WorkCard) -> String? {
        if let ch = c.routing?.chose { return "you chose \"\(ch)\"" }
        if case .question(_, _, let options, _, let answered?)? = c.moment, options.contains(answered.choice), !answered.choice.isEmpty {
            let name = answered.by.name.trimmingCharacters(in: .whitespaces)
            return "\(name.isEmpty ? "someone" : name) chose \"\(answered.choice)\""
        }
        return nil
    }

    /// "last worked 3d ago": the time words are `Words.ago`'s.
    public static func lastWorked(ms: Int64, now: Date) -> String { Words.ago(max(0, now.timeIntervalSince1970 - Double(ms) / 1000)) }

    /// The step the Duck is on: the daemon's verb and code, else its free-text step as the verb alone.
    static func nowLine(_ c: WorkCard) -> NowLine? {
        if let n = c.now { return NowLine(verb: n.verb, code: n.code) }
        if let step = c.currentStep { return NowLine(verb: step, code: nil) }
        return nil
    }

    /// The Ducklings line. The items are the card's, else the Task view's; the counts are the daemon's when it sent them.
    static func ducklingsLine(_ c: WorkCard, task: Work.TaskView?, paused: Bool) -> DucklingsLine? {
        var items = c.ducklings.enumerated().map { Work.Duckling(id: "\($0.offset)", name: $0.element.name, state: $0.element.state) }
        if items.isEmpty, let task { items = task.status.ducklings }
        return DucklingsLine.make(items, total: c.ducklingsTotal, done: c.ducklingsDone, paused: paused)
    }

    // MARK: Words

    public static func statusWord(_ s: WorkCardStatus) -> String {
        switch s {
        case .working: "Working"
        case .asking: "Needs you"
        case .waiting: "Waiting"
        case .done: "Done"
        case .failed: "Failed"
        }
    }

    public static func mark(_ s: WorkCardStatus) -> Mark {
        switch s {
        case .working: .working
        case .waiting: .waiting
        case .asking: .asking
        case .failed: .failed
        case .done: .done
        }
    }

    public static func childLine(_ c: WorkChild) -> ChildLine {
        let steps = "\(c.stepCount) \(c.stepCount == 1 ? "step" : "steps")"
        let detail: String?
        switch c.status {
        case .working: detail = c.currentStep
        case .done, .failed: detail = c.outcome
        case .waiting, .asking: detail = nil
        }
        let word = statusWord(c.status)
        let title = c.title.isEmpty ? "Untitled" : c.title
        let name = c.duck?.name ?? "Not started"
        return ChildLine(
            id: c.taskId, duckName: name, title: title, mark: mark(c.status), statusWord: word, detail: detail, steps: steps,
            sessionId: c.duck?.sessionId, spoken: "\(name),\(title), \(word)\(detail.map { ", \($0)" } ?? ""), \(steps)")
    }

    /// "Sibhi asked Pip · 3 steps" (1 step). Never "Pip asked Pip" (the daemon names no asker then) and never "0 steps": a part
    /// that is not known is left out, and the line may be empty.
    public static func meta(_ c: WorkCard) -> String {
        let who = c.askedBy.name.trimmingCharacters(in: .whitespaces)
        var parts: [String] = []
        if !who.isEmpty, who.caseInsensitiveCompare(c.duck.name.trimmingCharacters(in: .whitespaces)) != .orderedSame {
            parts.append("\(who) asked \(c.duck.name)")
        }
        if c.stepCount > 0 { parts.append("\(c.stepCount) \(c.stepCount == 1 ? "step" : "steps")") }
        return parts.joined(separator: " \u{00B7} ")
    }

    /// Whether the right-hand time is drawn: an open card always (it ticks); an ended one only with a known time above zero.
    public static func showsElapsed(_ c: WorkCard) -> Bool {
        guard c.status == .done || c.status == .failed else { return true }
        if let d = c.durationMs { return d > 0 }
        guard let end = c.endedAt else { return true }
        return end - c.startedAt > 0
    }

    /// The right-hand time of an ended card, from the daemon's `durationMs` when it sends one; nil when not known above zero.
    public static func duration(_ c: WorkCard) -> String? {
        guard c.status == .done || c.status == .failed, showsElapsed(c) else { return nil }
        if let d = c.durationMs { return clock(ms: d) }
        return c.endedAt.map { clock(ms: $0 - c.startedAt) }
    }

    /// Elapsed time as m:ss (h:mm:ss from an hour).
    public static func clock(ms: Int64) -> String {
        let s = max(0, Int(ms / 1000))
        if s >= 3600 { return String(format: "%d:%02d:%02d", s / 3600, (s % 3600) / 60, s % 60) }
        return String(format: "%d:%02d", s / 60, s % 60)
    }

    /// The right-hand time: how long a settled card took, how long an open one has run.
    public static func elapsed(_ c: WorkCard, now: Date) -> String {
        let end = c.endedAt ?? Int64(now.timeIntervalSince1970 * 1000)
        return clock(ms: end - c.startedAt)
    }

    public static func prWord(_ s: WorkMoment.PR.State) -> String {
        switch s { case .open: "Open"; case .merged: "Merged"; case .closed: "Closed" }
    }

    /// "+40 \u{2212}9 \u{00B7} 3 files".
    public static func diffstat(_ d: WorkMoment.Diffstat) -> String {
        "+\(d.added) \u{2212}\(d.removed) \u{00B7} \(RoomRipples.fileCount(d.files))"
    }

    /// "42 passed", "1 failed".
    public static func testsLine(_ t: WorkMoment.Tests) -> String {
        t.failed > 0 ? "\(t.failed) failed" : "\(t.passed) passed"
    }

    /// "Asha chose Wait for #214 \u{00B7} 9:33", "Dev allowed once", "Asha denied", "Sibhi shipped it", "Sibhi asked for changes", "Asha retried".
    /// An answer whose words are not one of the options was typed: "Sibhi replied \u{201C}wait for #214 first\u{201D}".
    public static func stamp(_ d: WorkDecision, options: [String], calendar: Calendar = .current, locale: Locale = .current) -> String {
        let name = d.by.name.trimmingCharacters(in: .whitespaces).isEmpty ? "Someone" : d.by.name
        let what: String
        switch d.kind {
        case .answer:
            what = options.contains(d.choice) || d.choice.isEmpty ? (d.choice.isEmpty ? "answered" : "chose \(d.choice)") : "replied \u{201C}\(d.choice)\u{201D}"
        case .allow: what = "allowed once"
        case .deny: what = "denied"
        case .ship: what = "shipped it"
        case .changes: what = d.choice.isEmpty ? "asked for changes" : "asked for changes: \u{201C}\(d.choice)\u{201D}"
        case .retry: what = "retried"
        case .other: what = "answered"
        }
        let line = "\(name) \(what)"
        return d.at > 0 ? "\(line) \u{00B7} \(RoomRipples.clock(d.at, calendar: calendar, locale: locale))" : line
    }

    // MARK: Fold

    /// An open moment still needs a person (or can still be acted on): such a card never folds.
    public static func hasOpenMoment(_ c: WorkCard) -> Bool {
        switch c.moment {
        case .question, .approval: return c.moment?.isAsking ?? false
        case .failure: return true
        case .result(let pr, _, _, _, _, let shipped): return pr?.state == .open && shipped == nil
        case nil: return c.status == .asking
        }
    }

    /// Settled: drawn from the daemon's `settled` field. A card without it follows WorkState's own rule from the card's status: done
    /// and failed are over, except a failed card that waits on a person (the three-failures Need), which never is.
    public static func isSettled(_ c: WorkCard) -> Bool {
        if let s = c.settled { return s }
        switch c.status {
        case .done: return true
        case .failed: if case .failures? = c.need { return false } else { return true }
        case .working, .waiting, .asking: return false
        }
    }

    /// "Fix the footer cutoff \u{00B7} PR #214 merged".
    public static func foldLine(_ c: WorkCard) -> String {
        guard let o = c.outcome else { return c.title }
        return "\(c.title) \u{00B7} \(o)"
    }

    /// The age at the end of a fold line ("1m").
    public static func foldAge(_ c: WorkCard, now: Date) -> String {
        RoomPresentation.relativeTime(at: c.endedAt ?? c.startedAt, now: now)
    }

    /// Whether the fold line shows the merged tick (`outcome` says merged or released).
    public static func foldDone(_ c: WorkCard) -> Bool {
        guard let o = c.outcome?.lowercased() else { return false }
        return o.contains("merged") || o.contains("released")
    }
}
