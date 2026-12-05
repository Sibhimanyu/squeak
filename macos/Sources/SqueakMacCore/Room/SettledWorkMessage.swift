import Foundation

// Phase B1: finished work reads like chat, not a log. A SETTLED work card is drawn as a Duck message (avatar, Duck name, time; the
// body is the daemon's `outcomeText`; under it a quiet chip row "Done · PR #99 · 12 steps"); live cards (working, waiting,
// asking) keep the card shape. Everything the row says is decided here so a test can pin it; the view only places it. The feed
// stays append-only and id-stable: a card that settles turns into a message in place, under the same row id "w:<taskId>".

public struct SettledWorkMessage: Sendable, Equatable {
    public var duckName: String
    public var sessionId: String
    /// The first sentence of the result; the card's title when the daemon sent none (or is older).
    public var body: String
    /// "Done", "PR #99", "Released 1.8.5", "12 steps", "3m": only the stats that are present and above zero, in this order.
    public var chips: [String]
    /// When the work ended (ms): the time beside the name.
    public var at: Int64
    /// The Duck's chat opens from the row's click and the \u{22EF} menu.
    public var openLabel: String
    public var spoken: String

    public init(_ card: WorkCard, rowAt: Int64 = 0) {
        duckName = card.duck.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Duck" : card.duck.name
        sessionId = card.duck.sessionId
        body = card.outcomeText ?? card.title
        chips = SettledWorkMessage.chips(card)
        at = SettledWorkMessage.time(card, rowAt: rowAt)
        openLabel = RoomRowPlan.openMenuLabel(for: RoomMessageAuthor(kind: .duck, key: "d:" + card.duck.sessionId, name: card.duck.name), canOpen: true) ?? "Open Duck"
        spoken = "\(duckName): \(body). \(chips.joined(separator: ", "))"
    }

    /// The time a settled card shows: when it ended, else when it began, else the row's own time.
    static func time(_ card: WorkCard, rowAt: Int64) -> Int64 {
        if let e = card.endedAt, e > 0 { return e }
        return card.startedAt > 0 ? card.startedAt : rowAt
    }

    /// "Done \u{00B7} PR #99 \u{00B7} 12 steps". Never "0 steps", never an unknown or zero duration.
    public static func chips(_ card: WorkCard) -> [String] {
        var out = [WorkCardPresentation.statusWord(card.status)]
        if case .result(let pr, _, _, let release, _, _)? = card.moment {
            if let pr { out.append("PR #\(pr.number)") }
            if let release { out.append("Released \(release.version)") }
        }
        if card.stepCount > 0 { out.append("\(card.stepCount) \(card.stepCount == 1 ? "step" : "steps")") }
        if WorkCardPresentation.showsElapsed(card), let ms = duration(card), ms > 0 { out.append(words(ms: ms)) }
        return out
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

/// Consecutive settled cards of one Duck group under one header: the same rule as chat messages (`RoomRowPlan.continuesGroup`: one
/// sender, five minutes), never a second one. A live card, a message, a day or unread divider ends a run. Row ids never change.
public enum RoomWorkMessages {
    public static func group(_ items: [RoomItem]) -> [RoomItem] {
        var out = items
        var prev: (key: String, at: Int64)?
        for (i, item) in items.enumerated() {
            guard case .work(var w) = item, WorkCardPresentation.isSettled(w.card) else {
                if case .work(var w) = item, w.continuesGroup { w.continuesGroup = false; out[i] = .work(w) }
                prev = nil
                continue
            }
            let at = SettledWorkMessage.time(w.card, rowAt: w.at)
            let key = w.card.duck.sessionId.isEmpty ? "n:" + w.card.duck.name : "d:" + w.card.duck.sessionId
            let continues = prev.map { RoomRowPlan.continuesGroup(sameAuthor: $0.key == key, gapMs: at - $0.at) } ?? false
            if w.continuesGroup != continues { w.continuesGroup = continues; out[i] = .work(w) }
            prev = (key, at)
        }
        return out
    }
}
