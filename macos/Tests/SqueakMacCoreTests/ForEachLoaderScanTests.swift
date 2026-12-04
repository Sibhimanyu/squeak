import Foundation
import Testing
@testable import SqueakMacCore

/// A `.task` or `.onAppear` attached to a `ForEach` never runs while the ForEach is empty (it has no children to appear), so a
/// loader hung there can never fill the list it feeds. Pond Streams were empty forever that way.
@Suite struct ForEachLoaderScanTests {
    private static func sources() throws -> [(path: String, text: String)] {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let walker = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var out: [(path: String, text: String)] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            out.append((String(url.path.dropFirst(root.path.count + 1)), try String(contentsOf: url, encoding: .utf8)))
        }
        #expect(out.count > 50, "scanned too few files: wrong root?")
        return out
    }

    /// Index just past the bracket group that opens at `i`.
    private static func end(of chars: [Character], from i: Int) -> Int {
        let open = chars[i], close: Character = open == "(" ? ")" : "}"
        var depth = 0, k = i
        while k < chars.count {
            if chars[k] == open { depth += 1 } else if chars[k] == close { depth -= 1; if depth == 0 { return k + 1 } }
            k += 1
        }
        return chars.count
    }

    /// Every `ForEach(...) { ... }` followed directly by a `.task` / `.onAppear` modifier: "line N".
    static func hits(in text: String) -> [String] {
        let chars = Array(text)
        var out: [String] = []
        var i = 0
        while i < chars.count - 8 {
            guard String(chars[i..<i + 7]) == "ForEach", chars[i + 7] == "(", i == 0 || !(chars[i - 1].isLetter || chars[i - 1].isNumber) else { i += 1; continue }
            var k = end(of: chars, from: i + 7)
            var j = k
            while j < chars.count, chars[j] == " " { j += 1 }
            if j < chars.count, chars[j] == "{" { k = end(of: chars, from: j) }
            // Walk the modifier chain: following lines that start with ".".
            var m = k
            while true {
                var n = m
                while n < chars.count, chars[n].isWhitespace { n += 1 }
                if n < chars.count - 1, chars[n] == "/", chars[n + 1] == "/" { while n < chars.count, chars[n] != "\n" { n += 1 }; m = n; continue }
                guard n < chars.count, chars[n] == "." else { break }
                let rest = String(chars[n..<min(n + 12, chars.count)])
                if rest.hasPrefix(".task") || rest.hasPrefix(".onAppear") {
                    out.append("line \(chars[0..<i].filter { $0 == "\n" }.count + 1)")
                    break
                }
                var e = n + 1
                while e < chars.count, chars[e].isLetter || chars[e].isNumber { e += 1 }
                if e < chars.count, chars[e] == "(" { e = end(of: chars, from: e) }
                while e < chars.count, chars[e] == " " { e += 1 }
                if e < chars.count, chars[e] == "{" { e = end(of: chars, from: e) }
                m = e
            }
            i = k
        }
        return out
    }

    @Test func noLoaderIsAttachedDirectlyToAForEach() throws {
        var bad: [String] = []
        var seen = 0
        for (path, text) in try Self.sources() {
            seen += text.components(separatedBy: "ForEach(").count - 1
            bad += Self.hits(in: text).map { "\(path):\($0)" }
        }
        #expect(seen > 20, "the scan stopped finding ForEach views")
        #expect(bad.isEmpty, "a .task/.onAppear on a ForEach never runs while it is empty; hang it on a view that always exists: \(bad)")
    }

    @Test func theScannerSeesTheBrokenShape() {
        let broken = "var body: some View {\n    ForEach(rows) { row in\n        Text(row.id)\n    }\n    .task { await load() }\n}\n"
        #expect(Self.hits(in: broken) == ["line 2"])
        let viaModifier = "ForEach(rows) { r in Text(r) }\n    .padding(4)\n    .onAppear { go() }\n"
        #expect(Self.hits(in: viaModifier) == ["line 1"])
        let inside = "ForEach(rows) { r in\n    Text(r)\n        .task { await load() }\n}\n.padding()\n"
        #expect(Self.hits(in: inside).isEmpty)
    }
}
