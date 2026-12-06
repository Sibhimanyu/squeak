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

    public enum Who: Equatable, Sendable { case person, duck, room }

    public struct Ask: Equatable, Sendable {
        public struct Option: Equatable, Sendable, Identifiable {
            public var label: String
            public var recommended: Bool
            public var id: String { label }
        }
        public var requestId: String
        public var kind: String
        public var question: String
        public var options: [Option]
        /// False once answered: the card shows its question and stops offering the options.
        public var isOpen: Bool
        public var isApproval: Bool { kind == "approval" }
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

    public static func toolsLine(count: Int) -> String { count == 1 ? "ran 1 tool" : "ran \(max(count, 0)) tools" }

    /// The daemon's items as flat rows, in the daemon's order (append-only; ids are the daemon's, so a row never changes identity).
    /// Consecutive `tools` items fold into one line under the first one's id. A run by one sender within `RoomMessages.groupGap`
    /// shares one name line.
    public static func rows(_ items: [DuckThreadItem]) -> [Row] {
        var out: [Row] = []
        var lastSender: (who: Who, name: String, at: Int64)?
        var toolRun: (id: String, total: Int)?
        for item in items {
            switch item.kind {
            case .tools:
                let n = item.count ?? 0
                if let run = toolRun, case .tools(let id, _)? = out.last {
                    toolRun = (run.id, run.total + n)
                    out[out.count - 1] = .tools(id: id, line: toolsLine(count: run.total + n))
                } else {
                    toolRun = (item.id, n)
                    out.append(.tools(id: item.id, line: toolsLine(count: n)))
                }
                lastSender = nil
            case .ask:
                guard let ask = item.ask else { continue }
                out.append(.ask(id: item.id, ask: Ask(
                    requestId: ask.requestId, kind: ask.kind, question: ask.question,
                    options: ask.options.map { .init(label: $0.label, recommended: $0.recommended) }, isOpen: ask.open)))
                lastSender = nil
                toolRun = nil
            case .person, .duck, .room:
                let who: Who = item.kind == .duck ? .duck : (item.kind == .room ? .room : .person)
                let name = item.author?.name ?? (who == .room ? "Room" : "")
                let first: Bool
                if let last = lastSender, last.who == who, last.name == name, item.at - last.at <= RoomMessages.groupGap { first = false } else { first = true }
                lastSender = (who, name, item.at)
                toolRun = nil
                out.append(.message(
                    id: item.id, who: who, name: name, at: item.at, text: item.text ?? "",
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

    /// What the existing answer path (`NativeAdapter.respond`) is called with for a press on option `label` of an open ask. A question is
    /// answered with the option's words under its question; an approval is Allow or Deny.
    public struct Answer: Equatable, Sendable {
        public var requestId: String
        public var allow: Bool
        public var answers: [String: String]?
    }

    public static func answer(_ ask: Ask, choosing label: String) -> Answer? {
        guard ask.isOpen, ask.options.contains(where: { $0.label == label }) else { return nil }
        if ask.isApproval {
            let word = label.lowercased()
            let allow = ["allow", "yes", "approve"].contains { word.hasPrefix($0) }
            return Answer(requestId: ask.requestId, allow: allow, answers: nil)
        }
        return Answer(requestId: ask.requestId, allow: true, answers: [ask.question: label])
    }
}
