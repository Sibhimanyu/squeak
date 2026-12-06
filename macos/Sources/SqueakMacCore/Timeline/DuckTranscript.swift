import Foundation

// The zoomed Duck's transcript (zoom-spec item 3, mock still 06): every decision the view draws, as pure functions over
// timeline turns plus tool details. Nothing here reads the live chat: the rows come from a `ZoomTranscriptSource`, so the
// owner's live chat and a read-only Member zoom (relay-fed timeline) draw the same runs, steps and steer captions.

/// Where the zoom's transcript gets its rows. The owner's zoom is `.live` (the view reads the chat's timeline itself);
/// a Member's read-only zoom hands the rows over. Read-only offers no action that changes the chat.
public enum ZoomTranscriptSource: Equatable, Sendable {
    case live(sessionKey: String)
    case readOnly(ZoomTranscriptRows)

    public var isReadOnly: Bool { if case .readOnly = self { true } else { false } }
}

/// The rows of a transcript held by value: turns and the tool details filed under their step ids.
public struct ZoomTranscriptRows: Equatable, Sendable {
    public var turns: [TimelineTurn]
    public var details: [String: ToolDetail]
    public var me: String?

    public init(turns: [TimelineTurn], details: [String: ToolDetail] = [:], me: String? = nil) {
        self.turns = turns; self.details = details; self.me = me
    }
}

/// Whose chat this is, for the name and avatar on the first message of a run.
public struct DuckIdentity: Equatable, Sendable {
    public var name: String
    public var colourSeed: String
    public var agent: String?

    public init(name: String, colourSeed: String, agent: String? = nil) {
        self.name = name; self.colourSeed = colourSeed; self.agent = agent
    }
}

public enum DuckTranscript {
    /// The widest a reply's lines run inside the 780pt column (about 86 characters of 14pt text).
    public static let maxLine: Double = 680
    /// A diff box shows this many rows, then "N more lines".
    public static let diffRows = 6
    /// Quiet steps (read, search, fetch) in a row of at least this many fold into one line.
    public static let foldFrom = 2

    // MARK: Rows

    public struct Diff: Equatable, Sendable {
        public var fileName: String
        public var added: Int
        public var removed: Int
        public var lines: [InlineDiffLine]
        public var hidden: Int
    }

    /// "6 passed" (`lead`) then ", 0 failed · Suite" (`rest`); `ok` false draws it as a failure.
    public struct Result: Equatable, Sendable {
        public var lead: String
        public var rest: String
        public var ok: Bool
        public var text: String { lead + rest }
    }

    public struct Line: Equatable, Identifiable, Sendable {
        /// `compact`: drawn as a step line here; `classic`: a row with its own behaviour (a subagent, a picture, a shown file).
        public enum Style: Equatable, Sendable { case compact, classic }
        public var id: String
        public var style: Style
        public var preview: ToolCallPreview
        public var running: Bool
        public var detail: ToolDetail?
        public var diff: Diff?
        public var result: Result?
        /// What a Run line opens to (its output); nil when the host holds none.
        public var opensOutput: Bool
        /// A step without a result worth a line, folded with its quiet neighbours.
        public var quiet: Bool { style == .compact && (preview.kind == .read || preview.kind == .search || preview.kind == .fetch) && diff == nil }
    }

    public enum Item: Equatable, Identifiable, Sendable {
        case line(Line)
        /// Consecutive quiet steps as one line, "Read 3 files · 2 searches", that opens to them.
        case fold(id: String, summary: String, lines: [Line])

        public var id: String {
            switch self {
            case .line(let l): l.id
            case .fold(let id, _, _): id
            }
        }
    }

    public enum Row: Equatable, Identifiable, Sendable {
        /// The Duck's message (its text is in the chat messages by this step id). `first`: carries the name and avatar.
        case reply(id: String, first: Bool)
        /// A run of tool steps, keyed by its first step, so it keeps its id as it grows.
        case steps(id: String, items: [Item])
        case thinking(id: String, step: ActivityStep)
        case steer(id: String, caption: String, text: String, author: TimelineAuthor?)
        case error(id: String, text: String)

        public var id: String {
            switch self {
            case .reply(let id, _): id
            case .steps(let id, _): "steps-\(id)"
            case .thinking(let id, _): id
            case .steer(let id, _, _, _): id
            case .error(let id, _): id
            }
        }
    }

    public struct TurnPlan: Equatable, Sendable {
        public var rows: [Row]
        /// The text being written would be the first message of its run: it carries the name and avatar too.
        public var streamFirst: Bool
    }

    // MARK: Plan

    /// Every turn's rows in the order things happened, ended turns too (no regrouping when a turn ends, so a row never
    /// re-keys). A run is the Duck's output with no person's message between: the first message of it carries the mark.
    public static func plan(_ rows: ZoomTranscriptRows, timeText: (Date?) -> String = { _ in "" }) -> [String: TurnPlan] {
        plan(turns: rows.turns, details: rows.details, me: rows.me, timeText: timeText)
    }

    public static func plan(turns: [TimelineTurn], details: [String: ToolDetail] = [:], me: String? = nil,
                            timeText: (Date?) -> String = { _ in "" }) -> [String: TurnPlan] {
        var out: [String: TurnPlan] = [:]
        var marked = false
        for turn in turns {
            switch ChatFeed.promptStyle(turn) {
            case .bubble, .queuedLine: marked = false
            case .none: break
            }
            var rows: [Row] = []
            var pending: [Line] = []
            var pendingId: String?
            func flush() {
                if let pendingId, !pending.isEmpty { rows.append(.steps(id: pendingId, items: fold(pending))) }
                pending = []; pendingId = nil
            }
            for s in turn.steps {
                if s.isMessage {
                    flush(); rows.append(.reply(id: s.id, first: !marked)); marked = true
                } else {
                    switch s.kind {
                    case .steer:
                        flush(); marked = false
                        let text = s.detail["text"]?.string ?? s.label
                        rows.append(.steer(id: s.id, caption: steerCaption(name: TimelineLabels.author(s.author, me: me), time: timeText(s.at)),
                                           text: text, author: s.author))
                    case .tool:
                        if pendingId == nil { pendingId = s.id }
                        pending.append(line(s, detail: details[s.id]))
                    case .thinking:
                        flush()
                        let full = s.detail["text"]?.string ?? ""
                        rows.append(.thinking(id: "think-\(s.id)", step: ActivityStep(kind: "thinking", text: s.status == .running ? NativeLiveState.thinkingText : full, at: s.at)))
                    case .error:
                        flush(); rows.append(.error(id: s.id, text: s.label))
                    default: break
                    }
                }
            }
            flush()
            out[turn.id] = TurnPlan(rows: rows, streamFirst: !marked)
        }
        return out
    }

    /// The task's prompt is the zoom's title, so the opening prompt that says the same thing is not drawn again (case and
    /// whitespace aside). Any other prompt, and every steer, still shows.
    public static func hidesPrompt(_ prompt: String, title: String?) -> Bool {
        func norm(_ s: String) -> String { s.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased() }
        guard let title, !norm(title).isEmpty else { return false }
        return norm(prompt) == norm(title)
    }

    /// The word a step line shows: the daemon says "Edit", "Run"; a step that is over reads as done ("Edited", "Ran", like the mock),
    /// one that is still running keeps the present tense. "Read" is both.
    public static func shownVerb(_ preview: ToolCallPreview, running: Bool) -> String {
        let verb = preview.shownVerb
        if running { return verb }
        switch verb {
        case "Edit": return "Edited"
        case "Write": return "Wrote"
        case "Run": return "Ran"
        case "Search": return "Searched"
        case "Find": return "Found"
        case "Fetch": return "Fetched"
        case "Load": return "Loaded"
        default: return verb
        }
    }

    /// "Sibhi · 9:34 · steer"; your own steer has no name to give, so it reads "You".
    public static func steerCaption(name: String?, time: String) -> String {
        [name ?? "You", time, "steer"].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// "9:34 AM" in the reader's own style.
    public static func clock(_ at: Date?, locale: Locale = .current, timeZone: TimeZone = .current) -> String {
        guard let at else { return "" }
        let f = DateFormatter()
        f.locale = locale; f.timeZone = timeZone; f.dateStyle = .none; f.timeStyle = .short
        return f.string(from: at)
    }

    // MARK: Steps

    static func line(_ s: TimelineStep, detail: ToolDetail?) -> Line {
        let preview = ToolCallLabel.preview(s.label)
        let running = s.status == .running
        var style = Line.Style.compact
        switch detail {
        case .subagent, .image, .shown, .text, .progress: style = .classic
        default: break
        }
        if preview.kind == .agent || preview.kind == .plan { style = .classic }
        var diff: Diff?
        var result: Result?
        var opens = false
        if style == .compact {
            if case .diff(let path, let lines)? = detail { diff = diffBox(path: path, lines: lines) }
            if case .output(let command, let tail, let ok)? = detail {
                result = Self.result(command: command, tail: tail, succeeded: ok)
                opens = !tail.isEmpty
            }
        }
        // A row shows the file's name; the diff box carries the path's own name too.
        var shown = preview
        if preview.targetIsPath { shown.target = fileName(preview.target) }
        return Line(id: s.id, style: style, preview: style == .classic ? preview : shown, running: running, detail: detail,
                    diff: diff, result: result, opensOutput: opens)
    }

    static func fileName(_ path: String) -> String {
        path.split(separator: "/").last.map(String.init) ?? path
    }

    /// The first few changed lines (removed, then added as they come) under the file's name and `+N −M`.
    public static func diffBox(path: String, lines: [InlineDiffLine]) -> Diff {
        let stat = InlineDiff.stat(lines)
        let body = lines.filter { $0.kind != .hunk }
        let shown = Array(body.prefix(diffRows))
        return Diff(fileName: fileName(path), added: stat.added, removed: stat.removed, lines: shown, hidden: body.count - shown.count)
    }

    /// Consecutive quiet steps fold once there are `foldFrom` of them; everything else stays a line. Ids never change as a
    /// run grows: a fold is keyed by its first step.
    public static func fold(_ lines: [Line]) -> [Item] {
        var out: [Item] = []
        var quiet: [Line] = []
        func flush() {
            if quiet.count >= foldFrom, let first = quiet.first { out.append(.fold(id: "fold-\(first.id)", summary: foldSummary(quiet), lines: quiet)) }
            else { out += quiet.map(Item.line) }
            quiet = []
        }
        for l in lines {
            if l.quiet { quiet.append(l) } else { flush(); out.append(.line(l)) }
        }
        flush()
        return out
    }

    /// "Read 3 files · 2 searches".
    public static func foldSummary(_ lines: [Line]) -> String {
        func n(_ k: ToolKind) -> Int { lines.filter { $0.preview.kind == k }.count }
        var parts: [String] = []
        if n(.read) > 0 { parts.append("Read \(n(.read)) \(n(.read) == 1 ? "file" : "files")") }
        if n(.search) > 0 { parts.append("\(n(.search)) \(n(.search) == 1 ? "search" : "searches")") }
        if n(.fetch) > 0 { parts.append("Fetched \(n(.fetch)) \(n(.fetch) == 1 ? "page" : "pages")") }
        return parts.joined(separator: " · ")
    }

    // MARK: Result line

    /// What a command's output says in one line: a test run's counts ("6 passed, 0 failed · Suite"), else a failure's last
    /// line; a command that simply worked has none.
    public static func result(command: String, tail: [String], succeeded: Bool?) -> Result? {
        let text = tail.suffix(60).joined(separator: "\n")
        if let counts = testCounts(text) {
            let suite = filter(in: command).map { " · \($0)" } ?? ""
            let failed = counts.failed > 0
            return Result(lead: failed ? "\(counts.failed) failed" : "\(counts.passed) passed",
                          rest: failed ? ", \(counts.passed) passed\(suite)" : ", \(counts.failed) failed\(suite)", ok: !failed && succeeded != false)
        }
        if succeeded == false, let last = tail.last(where: { !$0.trimmingCharacters(in: .whitespaces).isEmpty }) {
            let t = last.trimmingCharacters(in: .whitespaces)
            return Result(lead: t.count > 120 ? String(t.prefix(120)) + "…" : t, rest: "", ok: false)
        }
        return nil
    }

    static func testCounts(_ text: String) -> (passed: Int, failed: Int)? {
        func match(_ pattern: String) -> [Int]? {
            guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]),
                  let m = re.matches(in: text, range: NSRange(text.startIndex..., in: text)).last else { return nil }
            return (1..<m.numberOfRanges).compactMap { Range(m.range(at: $0), in: text).flatMap { Int(text[$0]) } }
        }
        // XCTest: "Executed 6 tests, with 0 failures".
        if let g = match(#"Executed (\d+) tests?, with (\d+) failures?"#), g.count == 2 { return (max(0, g[0] - g[1]), g[1]) }
        // Swift Testing: "Test run with 6 tests in 1 suite passed" / "... failed after 0.1 seconds with 2 issues".
        if let g = match(#"Test run with (\d+) tests? .*?(passed|failed)"#), let total = g.first {
            return text.range(of: #"Test run with \d+ tests? .*? failed"#, options: .regularExpression) != nil ? (0, total) : (total, 0)
        }
        // "6 passed, 0 failed", vitest's "Tests 1 failed | 6 passed (7)", pytest's "6 passed".
        let passed = match(#"(\d+) (?:passed|passing)"#)?.first
        let failed = match(#"(\d+) (?:failed|failing)"#)?.first
        if passed != nil || failed != nil { return (passed ?? 0, failed ?? 0) }
        return nil
    }

    /// The suite a command was narrowed to: `--filter X`.
    static func filter(in command: String) -> String? {
        let words = command.split(separator: " ").map(String.init)
        guard let i = words.firstIndex(of: "--filter"), i + 1 < words.count else { return nil }
        return words[i + 1].trimmingCharacters(in: CharacterSet(charactersIn: "\"'"))
    }
}
