import Foundation

// The composer's mention picker and inline chip (DESIGN.md §8.12, docs/specs/18-room-polish.md findings 3 and 4). A picked
// mention stays in the field as "@Name " (the same characters the daemon has always been sent); the field only draws the
// `@Name` as a chip, found again from the names the Room knows, so there is no range bookkeeping to drift. Pure; the view
// draws and the text view asks.

public extension RoomMention {
    /// What the mention list shows for what is typed after the `@`.
    enum PickerState: Sendable, Equatable {
        case hidden
        case list
        /// A typed name that nobody has: "No one called “zed”".
        case empty(typed: String)
    }

    static func pickerState(active: Active?, candidates: [Candidate]) -> PickerState {
        guard let active else { return .hidden }
        if !candidates.isEmpty { return .list }
        return active.query.isEmpty ? .hidden : .empty(typed: active.query)
    }

    /// The text a picked mention leaves in the draft.
    static func chipText(for c: Candidate) -> String { c.insertion ?? "@" + c.addressee.label + " " }

    struct Choice: Sendable, Equatable {
        public var draft: String
        /// Who the message now goes to; nil leaves it as it was (a Closed Duck's mention itself wakes it).
        public var recipient: RoomAddressee?
    }

    /// Picking `c` while `@token` is being typed: the token becomes the chip text, in place.
    static func choose(_ c: Candidate, active: Active?, in draft: String) -> Choice {
        var d = draft
        let text = chipText(for: c)
        if let active { d.replaceSubrange(active.range, with: text) }
        else if c.insertion != nil { d += (d.isEmpty || d.hasSuffix(" ") ? "" : " ") + text }
        else { return Choice(draft: draft, recipient: c.addressee) }
        return Choice(draft: d, recipient: c.insertion == nil ? c.addressee : nil)
    }

    /// Where the chips are, as UTF-16 ranges: an `@` at the start or after a space, then one of `names` (the longest that
    /// fits), then a space, the end or a closing mark.
    static func chipRanges(in draft: String, names: [String]) -> [Range<Int>] {
        let ns = draft as NSString
        let sorted = names.filter { !$0.isEmpty }.sorted { $0.utf16.count > $1.utf16.count }
        var out: [Range<Int>] = []
        var i = 0
        while i < ns.length {
            guard ns.character(at: i) == 0x40, i == 0 || isSpace(ns.character(at: i - 1)) else { i += 1; continue }
            var hit: Int?
            for n in sorted {
                let len = n.utf16.count, end = i + 1 + len
                guard end <= ns.length, ns.substring(with: NSRange(location: i + 1, length: len)) == n else { continue }
                if end == ns.length || isSpace(ns.character(at: end)) || ",.:;!?".utf16.contains(ns.character(at: end)) { hit = end; break }
            }
            if let end = hit { out.append(i..<end); i = end } else { i += 1 }
        }
        return out
    }

    private static func isSpace(_ u: unichar) -> Bool { u == 0x20 || u == 0x0A || u == 0x09 }

    struct Edit: Sendable, Equatable {
        public var draft: String
        /// The caret, UTF-16.
        public var caret: Int
    }

    /// Backspace with the caret at the end of, or inside, a chip: the chip goes whole. Nil when there is no chip there (the
    /// field deletes one character as usual).
    static func deletingBackward(in draft: String, caret: Int, names: [String]) -> Edit? {
        guard let r = chipRanges(in: draft, names: names).first(where: { $0.lowerBound < caret && caret <= $0.upperBound }) else { return nil }
        let ns = draft as NSString
        return Edit(draft: ns.replacingCharacters(in: NSRange(location: r.lowerBound, length: r.count), with: ""), caret: r.lowerBound)
    }

    /// The words a message carries once it goes to `to`: the recipient's own chip is taken out of the draft (the recipient
    /// leads the sent text, `roomText`), so what is posted is exactly what it was before chips existed. To everyone, or with
    /// no chip for the recipient, the draft goes as typed.
    static func body(_ draft: String, to: RoomAddressee) -> String {
        let trimmed = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard to != .everyone else { return trimmed }
        let ns = draft as NSString
        guard let r = chipRanges(in: draft, names: [to.label]).first else { return trimmed }
        var cut = NSRange(location: r.lowerBound, length: r.count)
        if NSMaxRange(cut) < ns.length, isSpace(ns.character(at: NSMaxRange(cut))), cut.location == 0 || isSpace(ns.character(at: cut.location - 1)) {
            cut.length += 1
        }
        return ns.replacingCharacters(in: cut, with: "").trimmingCharacters(in: .whitespacesAndNewlines)
    }
}
