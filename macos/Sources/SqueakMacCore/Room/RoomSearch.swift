import Foundation

// ⌘F in the Room (19.8). Pure: what matches, in what order, which match is active and the words the bar shows. The search
// covers what the Room has loaded (older pages are not fetched), and it reads the rows the Room draws, so a Task found by its
// title is the same card the person sees.

/// One found row. `target` is the id the view scrolls to and marks: a message's id, or a system line's (a Task card, a plan,
/// a note). A line folded into a run is found under the run's visible line.
public struct RoomSearchMatch: Sendable, Equatable, Identifiable {
    public enum Kind: Sendable, Equatable { case message, author, task, line }
    public var target: String
    public var kind: Kind
    public var id: String { target }
}

public enum RoomSearch {
    /// "No matches in the loaded Room"; the field's help adds that the search covers loaded messages.
    public static let emptyLine = "No matches in the loaded Room"
    public static let coverage = "Search covers loaded messages"
    public static let placeholder = "Search the Room"

    /// Case- and diacritic-insensitive, width-insensitive: "Zoë" is found by "zoe" and "ZOE".
    public static func fold(_ s: String) -> String {
        s.folding(options: [.caseInsensitive, .diacriticInsensitive, .widthInsensitive], locale: nil)
    }

    /// The query as it is matched: folded and trimmed. Empty means no search.
    public static func needle(_ query: String) -> String { fold(query).trimmingCharacters(in: .whitespacesAndNewlines) }

    public static func matches(_ text: String, needle: String) -> Bool { !needle.isEmpty && fold(text).contains(needle) }

    /// Every row that matches, oldest first (the order the Room is drawn in), one entry per row.
    public static func matches(in items: [RoomItem], query: String) -> [RoomSearchMatch] {
        let n = needle(query)
        guard !n.isEmpty else { return [] }
        var out: [RoomSearchMatch] = []
        for item in items {
            switch item {
            case .day, .unread: break
            case .work(let w):
                let c = w.card
                if [c.title, c.outcome ?? "", c.duck.name, c.askedBy.name].contains(where: { matches($0, needle: n) }) { out.append(RoomSearchMatch(target: w.id, kind: .task)) }
            case .system(let s): if let kind = lineKind(s, n) { out.append(RoomSearchMatch(target: s.id, kind: kind)) }
            case .group(let g):
                for (i, m) in g.messages.enumerated() {
                    // The name is drawn once, on the run's first message, so only that row can match by author.
                    if textMatches(m, n) { out.append(RoomSearchMatch(target: m.id, kind: .message)) }
                    else if i == 0, matches(g.author.name, needle: n) { out.append(RoomSearchMatch(target: m.id, kind: .author)) }
                }
            }
        }
        return out
    }

    private static func textMatches(_ m: RoomMessage, _ n: String) -> Bool {
        for part in m.parts {
            switch part {
            case .text(let t, _): if matches(t, needle: n) { return true }
            case .card(let c, let full): if matches(c.plain, needle: n) || (full.map { matches($0, needle: n) } ?? false) || (c.details.map { matches($0, needle: n) } ?? false) { return true }
            case .chip(_, let t): if matches(t, needle: n) { return true }
            default: break
            }
        }
        return m.attachments.contains { matches($0.name, needle: n) }
    }

    /// A Task: its title, the Duck's result line, the parent's title and the messages it carries. Any other line: its words.
    private static func lineKind(_ s: RoomSystemLine, _ n: String) -> RoomSearchMatch.Kind? {
        for l in [s] + s.earlier {
            if let t = l.task {
                let words = [t.title, t.result ?? "", t.parentTitle ?? ""] + t.discussion.map(\.text)
                if words.contains(where: { matches($0, needle: n) }) { return .task }
                continue
            }
            var words = [l.text]
            if let h = l.handoff { words += [h.from, h.to ?? "", h.plainBody] }
            if let st = l.status { words += [st.name, st.summary, st.detail ?? ""] }
            if let tr = l.trace { words += [tr.name, tr.text] }
            if words.contains(where: { matches($0, needle: n) }) { return .line }
        }
        return nil
    }

    // MARK: Stepping

    /// The match after (or before) `active`, wrapping at both ends; the first (or last) when nothing is active yet or the
    /// active one is gone. Nil when there is nothing to step to.
    public static func step(from active: String?, in matches: [RoomSearchMatch], forward: Bool) -> String? {
        guard !matches.isEmpty else { return nil }
        guard let active, let i = matches.firstIndex(where: { $0.target == active }) else {
            return forward ? matches.first?.target : matches.last?.target
        }
        return matches[(i + (forward ? 1 : matches.count - 1)) % matches.count].target
    }

    /// The active match after the list changed (typing, a new message): kept when it is still there, else the first.
    public static func reconcile(active: String?, in matches: [RoomSearchMatch]) -> String? {
        if let active, matches.contains(where: { $0.target == active }) { return active }
        return matches.first?.target
    }

    /// "2 of 5"; "No matches" when a query finds nothing; empty while the query is.
    public static func countText(active: String?, in matches: [RoomSearchMatch], query: String) -> String {
        guard !needle(query).isEmpty else { return "" }
        guard !matches.isEmpty else { return "No matches" }
        let i = active.flatMap { a in matches.firstIndex { $0.target == a } } ?? 0
        return "\(i + 1) of \(matches.count)"
    }
}
