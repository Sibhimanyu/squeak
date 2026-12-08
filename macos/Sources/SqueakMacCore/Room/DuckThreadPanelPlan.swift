import Foundation

// DESIGN.md 8.12, the Duck thread panel: a click on a Duck in the Room opens a panel on the Room's right with that Duck's thread.
// Every decision (which target is open, the rows from the daemon's items, the status words, the composer, the quote, how a click
// routes, how an answer goes) is here; the SwiftUI view only draws.

/// Which Duck's thread the Room's side panel shows (per Room). One at a time; opening another replaces it.
public struct DuckThreadState: Equatable, Sendable {
    public private(set) var target: RoomThreadTarget?
    public init(target: RoomThreadTarget? = nil) { self.target = target }

    public var isOpen: Bool { target != nil }

    /// A click on a Duck, its card or its message (no quote) or a Reply (a quote). The same Duck again keeps a quote already set when
    /// the new click brings none; another Duck starts clean.
    public mutating func open(_ next: RoomThreadTarget) {
        var t = next
        if let current = target, current.sessionId == next.sessionId, current.pondKey == next.pondKey, next.quotePostId == nil {
            t.quotePostId = current.quotePostId
        }
        target = t
    }

    public mutating func close() { target = nil }

    /// "Remove quote": the composer stops quoting; the panel stays.
    public mutating func removeQuote() { target?.quotePostId = nil }
}

public enum DuckThreadPanelPlan {
    // MARK: Click routing

    public enum Click: Equatable, Sendable {
        /// The thread panel opens (every plain click inside the Room).
        case thread
        /// ⌘-click: the Duck's chat is pinned as a tab.
        case pinTab
    }

    /// Every Duck click in the Room (avatar, name, card, message, settled message, Reply) goes to the thread; ⌘ keeps pinning.
    public static func route(command: Bool) -> Click { command ? .pinTab : .thread }

    // MARK: Layout

    public static let panelWidth: Double = 380
    public static let panelMinWidth: Double = 320
    /// The feed never narrows below this when the panel sits beside it; in a narrower pane the panel overlays its right edge.
    public static let feedMinWidth: Double = 420

    public enum Placement: Equatable, Sendable {
        case beside(width: Double)
        case over(width: Double)
        public var width: Double { switch self { case .beside(let w), .over(let w): w } }
    }

    public static func placement(roomWidth: Double) -> Placement {
        let spare = roomWidth - feedMinWidth
        if spare >= panelMinWidth { return .beside(width: min(panelWidth, spare)) }
        return .over(width: max(0, min(panelWidth, roomWidth)))
    }

    // MARK: Header

    public static let openDuckLabel = "Open Duck"
    public static let closeLabel = "Close"

    /// "Working", "Needs you", "Failed", "Idle": the Duck's own one-word state from the daemon's rollup (nil rollup reads Idle).
    public static func statusWords(_ status: StatusRollup?) -> String {
        switch status?.state ?? .idle {
        case .working: "Working"
        case .waiting: "Needs you"
        case .failed: "Failed"
        case .idle, .unread: "Idle"
        }
    }

    // MARK: Rows

    public struct Quote: Equatable, Sendable {
        public var postId: String
        public var text: String
    }

    public enum Who: Equatable, Sendable { case person, me, duck, room }

    public struct Ask: Equatable, Sendable {
        public struct Option: Equatable, Sendable, Identifiable {
            public var letter: String
            public var text: String
            public var recommended: Bool
            public var decision: String?
            public var id: String { letter }
        }
        public var requestId: String
        public var kind: DuckThreadAsk.Kind
        public var question: String
        public var options: [Option]
        /// False once answered (here or in the chat): the card shows its question and the answer, and stops offering the options.
        public var isOpen: Bool
        /// What was answered, once it is.
        public var answer: String?
        public var isApproval: Bool { kind != .question }
    }

    public enum Row: Equatable, Identifiable, Sendable {
        /// A person, Duck or Room message; `first` carries the avatar and name line (a run by one sender shows them once).
        case message(id: String, who: Who, name: String, at: Int64, text: String, quote: Quote?, first: Bool)
        /// "ran 4 tools": one quiet line.
        case tools(id: String, line: String)
        case ask(id: String, ask: Ask)

        public var id: String {
            switch self {
            case .message(let id, _, _, _, _, _, _), .tools(let id, _), .ask(let id, _): id
            }
        }
    }

    /// Only for a tools item that arrives without the daemon's words.
    public static func toolsLine(count: Int) -> String { count == 1 ? "ran 1 tool" : "ran \(max(count, 0)) tools" }

    /// The daemon's items as flat rows, in the daemon's order (append-only; ids are the daemon's, so a row never changes identity). A
    /// tools item is one quiet line in the daemon's words ("ran 4 tools"). A run by one sender within `RoomMessages.groupGap` shares
    /// one name line.
    public static func rows(_ items: [DuckThreadItem], owner: String? = nil) -> [Row] {
        var out: [Row] = []
        var lastSender: (who: Who, name: String, at: Int64)?
        for item in items {
            let at = Int64(item.at.timeIntervalSince1970 * 1000)
            switch item.kind {
            case .tools:
                out.append(.tools(id: item.id, line: item.text.flatMap { $0.isEmpty ? nil : $0 } ?? toolsLine(count: item.count ?? 0)))
                lastSender = nil
            case .ask:
                guard let ask = item.ask else { continue }
                out.append(.ask(id: item.id, ask: Ask(
                    requestId: ask.requestId, kind: ask.kind, question: ask.question,
                    options: ask.options.map { .init(letter: $0.letter, text: $0.text, recommended: $0.recommended || $0.letter == ask.recommended, decision: $0.decision) },
                    isOpen: ask.open, answer: ask.answer)))
                lastSender = nil
            case .person, .duck, .room:
                // The Owner's own words read "You" whatever their origin: the daemon's `me`, else the Owner's own name.
                let mine = item.author.kind == .person && (item.author.me || RoomRipples.isOwner(RoomTurnAuthor(name: item.author.name, me: false), owner: owner))
                let who: Who = mine ? .me : (item.kind == .duck ? .duck : (item.kind == .room ? .room : .person))
                let name = mine ? "You" : (item.author.name.isEmpty && who == .room ? "Room" : item.author.name)
                let first: Bool
                if let last = lastSender, last.who == who, last.name == name, at - last.at <= RoomMessages.groupGap { first = false } else { first = true }
                lastSender = (who, name, at)
                out.append(.message(
                    id: item.id, who: who, name: name, at: at, text: item.text ?? "",
                    quote: item.quote.map { Quote(postId: $0.postId, text: $0.text) }, first: first))
            }
        }
        return out
    }

    // MARK: Composer

    public static func placeholder(duckName: String) -> String {
        let n = duckName.trimmingCharacters(in: .whitespacesAndNewlines)
        return n.isEmpty ? "Message the Duck" : "Message \(n)"
    }

    public struct Composer: Equatable, Sendable {
        public var placeholder: String
        public var canSend: Bool
        /// The quoted message shown above the field with "Remove quote".
        public var quote: Quote?
    }

    /// `quotePostId` is the target's; its words come from the thread's own items (a Room message the thread shows), else from the
    /// words the Reply brought along. A quote with no words anywhere is not shown (and not sent).
    public static func composer(
        duckName: String, draft: String, sending: Bool, quotePostId: String?, items: [DuckThreadItem], fallbackQuoteText: String? = nil
    ) -> Composer {
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        return Composer(
            placeholder: placeholder(duckName: duckName), canSend: !words.isEmpty && !sending,
            quote: quote(postId: quotePostId, items: items, fallback: fallbackQuoteText))
    }

    public static func quote(postId: String?, items: [DuckThreadItem], fallback: String? = nil) -> Quote? {
        guard let postId, !postId.isEmpty else { return nil }
        let text = items.first { $0.id == postId }?.text ?? items.compactMap(\.quote).first { $0.postId == postId }?.text ?? fallback
        guard let text, !text.isEmpty else { return nil }
        return Quote(postId: postId, text: RoomMessages.shorten(text, 90))
    }

    // MARK: Answering an ask

    /// What the existing answer path is called with for a press on an open ask's option (`POST /native/requests/<id>`): a question is
    /// answered with the option's words under its question; an approval or plan sends the option's decision.
    public enum Answer: Equatable, Sendable {
        case respond(requestId: String, allow: Bool, answers: [String: String]?)
        case allowEditsForChat(requestId: String)
    }

    public static func answer(_ ask: Ask, choosing letter: String) -> Answer? {
        guard ask.isOpen, let option = ask.options.first(where: { $0.letter == letter }) else { return nil }
        if ask.isApproval {
            switch option.decision {
            case "deny": return .respond(requestId: ask.requestId, allow: false, answers: nil)
            case "allowEditsForChat": return .allowEditsForChat(requestId: ask.requestId)
            default: return .respond(requestId: ask.requestId, allow: option.decision == "allow", answers: nil)
            }
        }
        return .respond(requestId: ask.requestId, allow: true, answers: [ask.question: option.text])
    }
}
