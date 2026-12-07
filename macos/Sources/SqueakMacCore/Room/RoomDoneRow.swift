import Foundation

// Room cards (the approved mock, stills 04 and 06): a Task that is over is one message-like row: the Duck's one outcome sentence,
// a quiet chip row (Report, a file, the PR, "12 steps \u{00B7} 6m"), and "Show more" that opens at most four bullets inside the row,
// with "Full detail in the Report" under them when a Report exists. Every word is decided here (from the daemon's `outcomeView`
// where it sends one, from the card's older fields where it does not); the view only places it. The feed stays append-only and
// id-stable: a card that settles turns into this row in place, under the same row id "w:<taskId>".

public struct RoomDoneRow: Sendable, Equatable {
    public struct Chip: Sendable, Equatable, Identifiable {
        public enum Kind: Sendable, Equatable { case report, file, pr, steps }
        public var id: Int
        public var kind: Kind
        public var label: String
        /// What a press opens: a path, a URL or a PR number; empty for the steps chip (a label only).
        public var target: String
    }

    public var duckName: String
    public var sessionId: String
    /// What the Duck's colour is drawn from.
    public var colourSeed: String?
    /// The one sentence: the daemon's outcome sentence, else the first sentence of the result, else the card's title.
    public var sentence: String
    /// At most four.
    public var bullets: [String]
    public var chips: [Chip]
    /// When the work ended (ms): the time beside the name.
    public var at: Int64
    public var spoken: String

    public static let reportLine = "Full detail in the Report"
    public static let maxBullets = 4

    public init(_ card: WorkCard, rowAt: Int64 = 0) {
        duckName = card.duck.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Duck" : card.duck.name
        sessionId = card.duck.sessionId
        colourSeed = card.duck.colourSeed
        let view = card.outcomeView
        let said = view?.sentence.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        sentence = said.isEmpty ? (card.outcomeText ?? card.title) : said
        bullets = Array((view?.bullets ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.prefix(Self.maxBullets))
        chips = RoomDoneRow.chips(card)
        at = RoomDoneRow.time(card, rowAt: rowAt)
        spoken = "\(duckName): \(sentence). \(chips.map(\.label).joined(separator: ", "))"
    }

    /// "Show more" exists only when there is something inside to show.
    public var foldable: Bool { !bullets.isEmpty }

    /// The Report chip's target: "Full detail in the Report" opens it. Nil without a Report.
    public var report: Chip? { chips.first { $0.kind == .report } }

    public static func toggleLabel(open: Bool) -> String { open ? "Show less" : "Show more" }

    /// The time a settled card shows: when it ended, else when it began, else the row's own time.
    static func time(_ card: WorkCard, rowAt: Int64) -> Int64 {
        if let e = card.endedAt, e > 0 { return e }
        return card.startedAt > 0 ? card.startedAt : rowAt
    }

    /// The chips in the daemon's order, then "12 steps \u{00B7} 6m" last (made from the card's own counts when the daemon sent no
    /// steps chip). Only what is known appears: never "0 steps", never a zero duration, never a PR that is not there.
    static func chips(_ card: WorkCard) -> [Chip] {
        var out: [Chip] = []
        var hasSteps = false
        func add(_ kind: Chip.Kind, _ label: String, _ target: String) {
            guard !label.isEmpty else { return }
            out.append(Chip(id: out.count, kind: kind, label: label, target: target))
        }
        if let view = card.outcomeView, !view.chips.isEmpty {
            for c in view.chips {
                switch c.kind {
                case .report: add(.report, c.label.isEmpty ? "Report" : c.label, c.target)
                case .file: add(.file, c.label, c.target)
                case .pr: add(.pr, c.label, c.target)
                case .steps: hasSteps = true; add(.steps, c.label, "")
                case .unknown: break
                }
            }
        } else if case .result(let pr, _, _, let release, _, _)? = card.moment {
            if let pr { add(.pr, "PR #\(pr.number)", pr.url) }
            if let release { add(.pr, "Released \(release.version)", release.url) }
        }
        if !hasSteps, let steps = stepsLabel(card) { add(.steps, steps, "") }
        return out
    }

    /// "12 steps \u{00B7} 6m", "1 step", "6m"; nil when neither is known above zero.
    static func stepsLabel(_ card: WorkCard) -> String? {
        var parts: [String] = []
        if card.stepCount > 0 { parts.append("\(card.stepCount) \(card.stepCount == 1 ? "step" : "steps")") }
        if WorkCardPresentation.showsElapsed(card), let ms = duration(card), ms > 0 { parts.append(words(ms: ms)) }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    private static func duration(_ card: WorkCard) -> Int64? {
        if let d = card.durationMs { return d }
        guard let e = card.endedAt else { return nil }
        return e - card.startedAt
    }

    /// "45s", "12m", "1h 5m".
    public static func words(ms: Int64) -> String {
        let s = max(0, Int(ms / 1000))
        if s < 60 { return "\(max(1, s))s" }
        if s < 3600 { return "\(s / 60)m" }
        let m = (s % 3600) / 60
        return m == 0 ? "\(s / 3600)h" : "\(s / 3600)h \(m)m"
    }
}

/// Consecutive done rows of one Duck group under one header (its name and the time of the first): one Duck, nothing between them. A
/// live card, a message, a day or unread divider ends a run. Row ids never change. (The chat's five-minute rule is for messages:
/// finished work arrives in runs, hours apart, and the mock groups them.)
public enum RoomWorkMessages {
    public static func group(_ items: [RoomItem]) -> [RoomItem] {
        var out = items
        var prev: String?
        for (i, item) in items.enumerated() {
            guard case .work(var w) = item, WorkCardPresentation.isSettled(w.card) else {
                if case .work(var w) = item, w.continuesGroup { w.continuesGroup = false; out[i] = .work(w) }
                prev = nil
                continue
            }
            let key = w.card.duck.sessionId.isEmpty ? "n:" + w.card.duck.name : "d:" + w.card.duck.sessionId
            let continues = prev == key
            if w.continuesGroup != continues { w.continuesGroup = continues; out[i] = .work(w) }
            prev = key
        }
        return out
    }
}
