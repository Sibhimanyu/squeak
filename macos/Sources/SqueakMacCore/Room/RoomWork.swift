import Foundation

// Room v3, the work card in the feed: its row, the fold of settled cards, the composer's recipient chip and the "While you were
// away" digest. All pure; the views only draw. The feed stays append-only and id-stable: a card's row id is "w:<taskId>" for its
// whole life, an update repaints it in place, and folding or expanding changes the row's drawing, never its identity.

/// One work card as a feed row.
public struct RoomWorkRow: Sendable, Equatable, Identifiable {
    public var id: String { RoomWorkRow.id(card.id) }
    public var card: WorkCard
    /// Where it sits in time: its post's time, or the end of the feed until that post arrives.
    public var at: Int64
    /// A press in flight, or its refusal.
    public var local: RoomTaskLocal?
    /// Settled and not the newest unread: drawn as one line (the person can open it).
    public var folded: Bool
    /// Phase B1: a settled card drawn as a Duck message continues the run above it (same Duck, within `RoomMessages.groupGap`):
    /// no avatar or name of its own. Set by `RoomWorkMessages.group`; false for a live card.
    public var continuesGroup = false
    /// Member Room v3: what became of the Member's last press on this card (the Member's daemon computed it); nil for an Owner.
    public var decision: MemberDecision?
    /// A Member's view of someone else's Pond: Owner-only buttons (Ship it) are not offered.
    public var memberView = false

    public static func id(_ taskId: String) -> String { "w:" + taskId }

    public init(card: WorkCard, at: Int64, local: RoomTaskLocal? = nil, folded: Bool = false, decision: MemberDecision? = nil, memberView: Bool = false) {
        self.card = card; self.at = at; self.local = local; self.folded = folded; self.decision = decision; self.memberView = memberView
    }
}

/// Settled cards fold to one line, except the newest one the person has not seen yet.
public enum RoomWorkFold {
    /// `seenAt`: when the Room was last read (ms); nil counts everything as unread. The row keeps its id either way.
    public static func apply(to items: [RoomItem], seenAt: Int64?) -> [RoomItem] {
        let settled = items.enumerated().compactMap { i, item -> (Int, WorkCard)? in
            guard case .work(let w) = item, WorkCardPresentation.isSettled(w.card) else { return nil }
            return (i, w.card)
        }
        guard !settled.isEmpty else { return items }
        let floor = seenAt ?? 0
        let newestUnread = settled.last { ($0.1.endedAt ?? $0.1.startedAt) > floor }?.0
        var out = items
        for (i, _) in settled {
            guard case .work(var w) = items[i] else { continue }
            w.folded = i != newestUnread
            out[i] = .work(w)
        }
        return out
    }

    /// The card with this id, if a work row in `items` has it.
    public static func card(_ taskId: String, in items: [RoomItem]) -> WorkCard? {
        for item in items { if case .work(let w) = item, w.card.id == taskId { return w.card } }
        return nil
    }
}

/// Who the composer's words go to: the Room (default), a Duck as new work ("@Pip ..."), or the one open question as its answer.
public enum RecipientChip {
    public struct Offer: Sendable, Equatable {
        public var duck: String
        public var cardId: String
        public var requestId: String
    }

    public struct Plan: Sendable, Equatable {
        /// "To Room" or "To Pip \u{00B7} new work".
        public var base: String
        /// The Duck the draft names, when it does.
        public var newWorkFor: String?
        /// Offered while one question is open and the person types (never when the draft names a Duck).
        public var offer: Offer?

        /// The chip's words: the answering offer once taken, else the base.
        public func label(answering: Bool) -> String {
            if answering, let o = offer { return "To \(o.duck) \u{00B7} answering" }
            return base
        }
        public var offerLabel: String? { offer.map { "To \($0.duck) \u{00B7} answering" } }
    }

    public enum Send: Sendable, Equatable {
        case room(String)
        case answer(cardId: String, requestId: String, text: String)
    }

    public static let room = "To Room"

    /// A draft that starts with or contains "@<Duck>" (whole word, longest name first) is new work for that Duck.
    public static func plan(draft: String, duckNames: [String], cards: [WorkCard]) -> Plan {
        if let name = mentioned(in: draft, names: duckNames) {
            return Plan(base: "To \(name) \u{00B7} new work", newWorkFor: name, offer: nil)
        }
        let typing = !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        let open = cards.compactMap { c -> Offer? in
            guard c.status == .asking, case .question(let requestId, _, _, _, let answered)? = c.moment, answered == nil else { return nil }
            return Offer(duck: c.duck.name, cardId: c.actTaskId, requestId: requestId)
        }
        return Plan(base: room, newWorkFor: nil, offer: typing && open.count == 1 ? open[0] : nil)
    }

    /// What Send does: with the answering offer taken the text answers the question; otherwise it is a Room message.
    public static func send(_ plan: Plan, answering: Bool, text: String) -> Send {
        if answering, let o = plan.offer { return .answer(cardId: o.cardId, requestId: o.requestId, text: text) }
        return .room(text)
    }

    /// The Duck an "@name" in the draft names (an `@` at the start or after a space, the name whole, not a prefix of a longer word).
    static func mentioned(in draft: String, names: [String]) -> String? {
        let hay = draft.lowercased()
        for name in names.sorted(by: { $0.count > $1.count }) where !name.isEmpty {
            let needle = "@" + name.lowercased()
            var from = hay.startIndex
            while let r = hay.range(of: needle, range: from..<hay.endIndex) {
                let startOk = r.lowerBound == hay.startIndex || hay[hay.index(before: r.lowerBound)].isWhitespace
                let endOk = r.upperBound == hay.endIndex || !(hay[r.upperBound].isLetter || hay[r.upperBound].isNumber)
                if startOk && endOk { return name }
                from = r.upperBound
            }
        }
        return nil
    }
}

// MARK: - While you were away

public struct AwayItem: Sendable, Equatable, Decodable, Identifiable {
    public enum Kind: String, Sendable, Equatable { case needsYou = "needs-you", landed, failed, messages, other }
    public var id: String
    public var kind: Kind
    public var text: String
    public var cardId: String?
    public var sessionId: String?
    public var postId: String?
    /// Member Room v3 (additive): the open question or approval this item is about, and what the person can do with it from here.
    public var requestId: String?
    public var action: Action?
    public enum Action: String, Sendable, Equatable { case answer, allow }
    public init(
        id: String, kind: Kind, text: String, cardId: String? = nil, sessionId: String? = nil, postId: String? = nil,
        requestId: String? = nil, action: Action? = nil
    ) {
        self.id = id; self.kind = kind; self.text = text; self.cardId = cardId; self.sessionId = sessionId; self.postId = postId
        self.requestId = requestId; self.action = action
    }
    private enum CodingKeys: String, CodingKey { case id, kind, text, cardId, sessionId, postId, requestId, action }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(Kind.init(rawValue:)) ?? .other
        func opt(_ k: CodingKeys) -> String? { (try? c.decode(String.self, forKey: k)).flatMap { $0.isEmpty ? nil : $0 } }
        cardId = opt(.cardId); sessionId = opt(.sessionId); postId = opt(.postId)
        requestId = opt(.requestId)
        action = opt(.action).flatMap(Action.init(rawValue:))
    }

    /// What the away list offers on the card's behalf: Allow once presses through the card's own decide path; Answer opens the card
    /// (its options and words field are the card's). Nil without an action, a request and a card to act on.
    public enum CardAction: Sendable, Equatable {
        case allow(taskId: String, requestId: String)
        case answer(taskId: String)
    }
    public var cardAction: CardAction? {
        guard let action, let cardId else { return nil }
        switch action {
        case .allow: return requestId.map { .allow(taskId: cardId, requestId: $0) }
        case .answer: return .answer(taskId: cardId)
        }
    }

    /// Where a click goes: its card, else its post; nil when the item names neither.
    public enum Target: Sendable, Equatable { case card(String), post(String) }
    public var target: Target? {
        if let cardId { return .card(cardId) }
        if let postId { return .post(postId) }
        return nil
    }
}

/// `GET .../room/away`: what happened since the person last read. Empty means no header.
public struct AwayDigest: Sendable, Equatable, Decodable {
    public var since: Int64
    public var items: [AwayItem]
    public init(since: Int64 = 0, items: [AwayItem] = []) { self.since = since; self.items = items }
    private enum CodingKeys: String, CodingKey { case since, items }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        since = WorkWire.ms(c, .since) ?? 0
        items = ((try? c.decode([WorkWire.Lenient<AwayItem>].self, forKey: .items)) ?? []).compactMap(\.value)
    }

    public var isEmpty: Bool { items.isEmpty }
    public var needsYouCount: Int { items.filter { $0.kind == .needsYou }.count }

    public static let title = "While you were away"

    /// "2h 14m", "14m", "1d 3h"; nil when `since` is not known.
    public func away(now: Date) -> String? {
        guard since > 0 else { return nil }
        let s = max(0, Int(now.timeIntervalSince1970 - Double(since) / 1000))
        let m = s / 60
        if m < 1 { return "just now" }
        if m < 60 { return "\(m)m" }
        if m < 1440 { return m % 60 == 0 ? "\(m / 60)h" : "\(m / 60)h \(m % 60)m" }
        let d = m / 1440, h = (m % 1440) / 60
        return h == 0 ? "\(d)d" : "\(d)d \(h)h"
    }

    /// "1 needs you"; nil when nothing does.
    public var needsLine: String? { needsYouCount > 0 ? "\(needsYouCount) needs you" : nil }

    /// Reads the route's answer; a malformed body is no digest.
    public static func decode(_ data: Data) -> AwayDigest? { try? JSONDecoder().decode(AwayDigest.self, from: data) }
}

/// The header's local state for one visit: closed (X) or collapsed. Nothing is remembered past the visit.
public struct AwayState: Sendable, Equatable {
    public var dismissed = false
    public var collapsed = false
    public init() {}
    /// The header shows when the digest has items and it was not closed this visit.
    public func shows(_ digest: AwayDigest?) -> Bool { !dismissed && !(digest?.isEmpty ?? true) }
}

public extension RoomClient {
    /// `GET .../room/away`; nil from a host without the route.
    func away(project: String, since: Int64? = nil) async throws -> AwayDigest? {
        var path = member ? "/native/ponds/\(NativeHostClient.id(project))/room/away" : "/native/projects/\(NativeHostClient.id(project))/room/away"
        if let since { path += "?since=\(since)" }
        do {
            let data = try await host.call("GET", path, timeout: 10)
            guard let digest = AwayDigest.decode(data) else { throw NativeHostError.badResponse }
            return digest
        } catch where PondsClient.isAbsent(error) { return nil }
    }
}
