import Foundation
import Testing

// docs/specs/14-cursors.md: the hand cursor comes from the shared styles, so no view adds it by hand.
//
// Source scan over Sources/SqueakMac. Three rules:
//  1. `.buttonStyle(.plain)` / `PlainButtonStyle()` show the arrow: use `.buttonStyle(.squeakPlain)`. A `.plain` on a line that
//     also has `.menuStyle(` is a system menu (arrow by design) and is skipped; any other need goes on `plainAllowlist`.
//  2. `.onTapGesture { }` shows the arrow: use `.clickable { }`. `.onTapGesture(count:` is a double-click reset on a divider
//     or handle (not the primary action) and is skipped; anything else goes on `tapAllowlist`.
//  3. Every `: ButtonStyle` / `: PrimitiveButtonStyle` declaration applies the hand: its brace-matched body must mention
//     `pointerHand(`.
// Allowlist entries are `file:reason` (never line numbers), file being the path relative to Sources/SqueakMac.
struct CursorRuleTests {
    /// Where a plain button style stays: the arrow is wanted.
    static let plainAllowlist: [String] = []

    /// Where `onTapGesture` stays: it does not act, or it is the shared modifier itself.
    static let tapAllowlist: [String] = [
        "PointerHand.swift:shared-clickable-modifier",
        "CommandPaletteView.swift:dismiss-backdrop",
        "NewChatChrome.swift:focus-text-box",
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
}
