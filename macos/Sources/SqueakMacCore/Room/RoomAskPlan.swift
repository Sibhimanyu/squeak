import Foundation

/// One button of a Duck's question: tapping it answers with `letter` (the same answer the lettered rows always sent).
public struct RoomAskAction: Sendable, Equatable, Identifiable {
    public var letter: String
    public var title: String
    /// The filled button: the Duck's recommended option, or Yes of a yes/no question.
    public var isPrimary: Bool
    public var id: String { letter }
}

/// How a question is drawn, from the host's words only (13.8a): the buttons in the order the host sent them, the reply box
/// for a text question, and whether it waits quietly. Nothing here chooses an option, reorders or invents one.
public enum RoomAskPlan {
    /// The format the host sent; an ask from a host that sends none reads from its options (some: choices, none: text).
    public static func format(_ ask: RoomAsk) -> RoomAskFormat { ask.format ?? (ask.options.isEmpty ? .text : .choices) }

    /// One button per option, in the host's order. A `text` question has none. A `yesno` question is two buttons, Yes filled.
    public static func actions(_ ask: RoomAsk) -> [RoomAskAction] {
        switch format(ask) {
        case .text: return []
        case .yesno:
            guard ask.options.count == 2 else { return [] }
            return ask.options.enumerated().map { RoomAskAction(letter: $1.letter, title: $1.text, isPrimary: $0 == 0) }
        case .choices:
            return ask.options.map { RoomAskAction(letter: $0.letter, title: $0.text, isPrimary: $0.recommended) }
        }
    }

    /// The plain reply box: a text question, or a question whose buttons the host did not send.
    public static func showsReplyBox(_ ask: RoomAsk) -> Bool { actions(ask).isEmpty }

    /// A `whenever` question: drawn quieter, no amber edge, and not counted.
    public static func isQuiet(_ ask: RoomAsk?) -> Bool { ask?.urgency == .whenever }
}

/// The Needs-you list in the host's one order (13.7b). The Mac does not sort: listed items take the host's order, and an item
/// the host did not list (a Task, a failed Duck) keeps the place it had.
public enum NeedsYouOrder {
    public static func apply<T>(_ items: [T], order: [String], key: (T) -> String?) -> [T] {
        guard !order.isEmpty else { return items }
        let rank = Dictionary(order.enumerated().map { ($1, $0) }, uniquingKeysWith: { a, _ in a })
        // The slots the listed items hold are refilled, in the host's order; every other slot stays as it was.
        let slots = items.indices.filter { key(items[$0]).flatMap { rank[$0] } != nil }
        let listed = slots.map { items[$0] }.sorted { (rank[key($0)!] ?? 0) < (rank[key($1)!] ?? 0) }
        var out = items
        for (slot, item) in zip(slots, listed) { out[slot] = item }
        return out
    }
}
