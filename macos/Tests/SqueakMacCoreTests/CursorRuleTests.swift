import Foundation
import Testing

// docs/specs/14-cursors.md: the hand cursor comes from the shared styles, so no view adds it by hand.
//
// Source scan over Sources/SqueakMac. Three rules:
//  1. `.buttonStyle(.plain)` / `PlainButtonStyle()` show the arrow: use `.buttonStyle(.squeakPlain)`. A `.plain` on a line that
//     also has `.menuStyle(` is a system menu (arrow by design) and is skipped; any other need goes on `plainAllowlist`.
//  2. `.onTapGesture { }` shows the arrow: use `.clickable { }`. `.onTapGesture(count:` is a double-click reset on a divider
//     or handle (not the primary action) and is skipped; anything else goes on `tapAllowlist`.
//  3. `.gesture(TapGesture` / `.simultaneousGesture(TapGesture` / `.highPriorityGesture(TapGesture` are taps too: the same rule as 2.
//     `TapGesture(count: 2)` is a double-click shortcut beside a primary click (pin, rename), skipped; the rest goes on `tapAllowlist`.
//  4. A hover-underline affordance (`.underline(hovering...)`) says "this acts": its enclosing view must be a Button with a
//     non-`.plain` style (`.squeakPlain` or a custom one, which rule 5 makes apply the hand) or use `.clickable(`.
//  5. Every `: ButtonStyle` / `: PrimitiveButtonStyle` declaration applies the hand: its brace-matched body must mention
//     `pointerHand(`.
//  6. A menu keeps the Mac's arrow: no `.pointerHand(` and no `.squeakPlain` on a system `Menu {` / `Menu(...)` view, and no
//     outer `.pointerHand(` on Squeak's own `SqueakMenu {` (it draws its trigger itself, and a `.squeakPlain` trailing it is
//     the environment style of that trigger, not a hand added on top). Heuristic: find the token (not part of a longer name such as `CommandMenu`), take its
//     paren and brace groups (content and `label:` closures), then every following line that starts with `.` (the modifier
//     chain), brace-matched. A forbidden string anywhere in that extent is a hit. Strings holding brackets can fool the
//     matcher; the `checked` floor catches a scan that stops finding menus.
// Allowlist entries are `file:reason` (never line numbers), file being the path relative to Sources/SqueakMac.
struct CursorRuleTests {
    /// Where a plain button style stays: the arrow is wanted.
    static let plainAllowlist: [String] = []

    /// Where `onTapGesture` stays: it does not act, or it is the shared modifier itself.
    static let tapAllowlist: [String] = [
        "PointerHand.swift:shared-clickable-modifier",
        "CommandPaletteView.swift:dismiss-backdrop",
        "NewChatChrome.swift:focus-text-box",
        "Room/RoomFlatRows.swift:duck-message-body-opens-thread-no-hand-over-selectable-text",
        "Ponds/PondMemoryView.swift:pin-hover-pill-while-its-menu-is-open",
    ]

    private static func sources() throws -> [(path: String, text: String)] {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var out: [(path: String, text: String)] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let rel = String(url.path.dropFirst(root.path.count + 1))
            out.append((rel, try String(contentsOf: url, encoding: .utf8)))
        }
        #expect(out.count > 50, "scanned too few files: wrong root?")
        return out
    }

    private static func allowed(_ file: String, in list: [String]) -> Bool {
        list.contains { $0.hasPrefix(file + ":") }
    }

    private static func lines(_ text: String) -> [String] {
        text.split(separator: "\n", omittingEmptySubsequences: false).map(String.init)
    }

    @Test func noPlainButtonStyleOutsideTheAllowlist() throws {
        var bad: [String] = []
        for (path, text) in try Self.sources() where !Self.allowed(path, in: Self.plainAllowlist) {
            for (i, l) in Self.lines(text).enumerated() {
                guard l.contains(".buttonStyle(.plain)") || l.replacingOccurrences(of: "SqueakPlainButtonStyle()", with: "").contains("PlainButtonStyle()") else { continue }
                if l.contains(".menuStyle(") { continue }
                bad.append("\(path):\(i + 1)")
            }
        }
        #expect(bad.isEmpty, "use .buttonStyle(.squeakPlain) (the hand), or allowlist with a reason: \(bad)")
    }

    @Test func noOnTapGestureOutsideTheAllowlist() throws {
        var bad: [String] = []
        for (path, text) in try Self.sources() where !Self.allowed(path, in: Self.tapAllowlist) {
            for (i, l) in Self.lines(text).enumerated() {
                guard l.contains(".onTapGesture"), !l.contains(".onTapGesture(count:") else { continue }
                bad.append("\(path):\(i + 1)")
            }
        }
        #expect(bad.isEmpty, "use .clickable { } (the hand), or allowlist with a reason: \(bad)")
    }

    @Test func noTapGestureFormsOutsideTheAllowlist() throws {
        var bad: [String] = []
        for (path, text) in try Self.sources() where !Self.allowed(path, in: Self.tapAllowlist) {
            for (i, l) in Self.lines(text).enumerated() {
                for form in [".gesture(TapGesture", ".simultaneousGesture(TapGesture", ".highPriorityGesture(TapGesture"] {
                    guard l.contains(form), !l.contains("TapGesture(count:") else { continue }
                    bad.append("\(path):\(i + 1)")
                }
            }
        }
        #expect(bad.isEmpty, "use .clickable { } (the hand), or allowlist with a reason: \(bad)")
    }

    @Test func hoverUnderlinedAffordancesGetTheHand() throws {
        var checked = 0
        var bad: [String] = []
        for (path, text) in try Self.sources() {
            let ls = Self.lines(text)
            for (i, l) in ls.enumerated() where l.contains(".underline(hover") {
                checked += 1
                // The enclosing declaration: nearest line above starting a struct (column 0 or 4), to the next one.
                var start = i
                while start > 0, !ls[start].hasPrefix("struct ") && !ls[start].hasPrefix("private struct ") && !ls[start].hasPrefix("extension ") { start -= 1 }
                var end = i + 1
                while end < ls.count, !ls[end].hasPrefix("struct ") && !ls[end].hasPrefix("private struct ") && !ls[end].hasPrefix("extension ") { end += 1 }
                let body = ls[start..<end].joined(separator: "\n")
                let styled = body.contains(".buttonStyle(") && !body.contains(".buttonStyle(.plain)") && !body.contains("PlainButtonStyle()")
                if !styled && !body.contains(".clickable(") { bad.append("\(path):\(i + 1)") }
            }
        }
        #expect(checked >= 2, "found only \(checked) hover underlines")
        #expect(bad.isEmpty, "a hover-underlined element must be a Button with .squeakPlain (or a custom style) or use .clickable: \(bad)")
    }

    @Test func everyCustomButtonStyleAppliesTheHand() throws {
        var checked = 0
        var bad: [String] = []
        for (path, text) in try Self.sources() {
            for decl in [": ButtonStyle", ": PrimitiveButtonStyle"] {
                var from = text.startIndex
                while let r = text.range(of: decl, range: from..<text.endIndex) {
                    from = r.upperBound
                    // Only declarations (`struct Name: ButtonStyle {`), not `where Self == ...` or generics.
                    let lineStart = text[..<r.lowerBound].lastIndex(of: "\n").map { text.index(after: $0) } ?? text.startIndex
                    guard text[lineStart..<r.lowerBound].contains("struct ") else { continue }
                    checked += 1
                    guard let open = text[r.upperBound...].firstIndex(of: "{") else { bad.append(path); continue }
                    var depth = 0
                    var idx = open
                    var end = text.endIndex
                    while idx < text.endIndex {
                        if text[idx] == "{" { depth += 1 }
                        if text[idx] == "}" { depth -= 1; if depth == 0 { end = idx; break } }
                        idx = text.index(after: idx)
                    }
                    if !text[open..<end].contains("pointerHand(") {
                        bad.append("\(path): \(text[lineStart..<open].trimmingCharacters(in: .whitespaces))")
                    }
                }
            }
        }
        #expect(checked >= 13, "found only \(checked) custom button styles")
        #expect(bad.isEmpty, "a custom button style must apply .pointerHand(isEnabled): \(bad)")
    }

    /// The text of a menu view: the token, its paren/brace groups and the modifier chain that follows.
    private static func menuExtents(in text: String) -> [(line: Int, body: String, system: Bool)] {
        let chars = Array(text)
        var out: [(Int, String, Bool)] = []
        for token in ["SqueakMenu", "Menu"] {
            let t = Array(token)
            var i = 0
            while i + t.count < chars.count {
                defer { i += 1 }
                guard Array(chars[i..<i + t.count]) == t else { continue }
                if i > 0, chars[i - 1].isLetter || chars[i - 1].isNumber || chars[i - 1] == "_" { continue }
                let next = chars[i + t.count]
                let after = String(chars[(i + t.count)...].prefix(2))
                guard next == "(" || after == " {" else { continue }
                var depth = 0
                var j = i + t.count
                scan: while j < chars.count {
                    let c = chars[j]
                    if "({[".contains(c) { depth += 1 }
                    if ")}]".contains(c) { depth -= 1 }
                    if c == "\n", depth == 0 {
                        var k = j + 1
                        while k < chars.count, chars[k] == " " || chars[k] == "\n" { k += 1 }
                        if k < chars.count, chars[k] == "." { j = k; continue scan }
                        break
                    }
                    j += 1
                }
                let line = chars[..<i].filter { $0 == "\n" }.count + 1
                out.append((line, String(chars[i..<min(j, chars.count)]), token == "Menu"))
            }
        }
        return out
    }

    @Test func menusKeepTheArrow() throws {
        var checked = 0
        var bad: [String] = []
        for (path, text) in try Self.sources() {
            for (line, body, system) in Self.menuExtents(in: text) {
                checked += 1
                if body.contains(".pointerHand(") || (system && body.contains(".squeakPlain")) { bad.append("\(path):\(line)") }
            }
        }
        #expect(checked >= 30, "found only \(checked) menus")
        #expect(bad.isEmpty, "a menu keeps the arrow: no .pointerHand( on any menu, no .squeakPlain on a system Menu: \(bad)")
    }
}
