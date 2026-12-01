import Foundation
import Testing

/// 05.17: `PondsModel` is a feature model injected by environment. A SwiftUI view reads `@Environment(PondsModel.self)`;
/// `PondsModel.shared` is the one instance for NON-VIEW callers (AppModel, the daemon wiring, window controllers) and the
/// composition root that injects it. This scans every top-level `struct ...: View` in Sources/SqueakMac.
@Suite struct PondsModelEnvironmentScanTests {
    /// Files still reading `PondsModel.shared` inside views: another lane edits them.
    static let allowlist: [String: String] = [
        "WorkbenchSidebar.swift": "CD lane, swap later",
    ]

    static let header = try! NSRegularExpression(
        pattern: #"^(?:@\w+(?:\([^)]*\))?\s+)*(?:private |fileprivate |public |internal |final )*(struct|class|enum|extension|actor)\s+(\w+)([^{]*)\{\s*$"#)

    static var root: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
    }

    static func swiftFiles() -> [URL] {
        let e = FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil)
        return (e?.allObjects as? [URL] ?? []).filter { $0.pathExtension == "swift" }
    }

    /// (line number, name) of each view struct that reads `PondsModel.shared`.
    static func offendingViews(in text: String) -> [(Int, String)] {
        let lines = text.components(separatedBy: "\n")
        var found: [(Int, String)] = []
        var i = 0
        while i < lines.count {
            let line = lines[i]
            let range = NSRange(line.startIndex..., in: line)
            guard let m = header.firstMatch(in: line, range: range) else { i += 1; continue }
            var j = i + 1
            while j < lines.count, lines[j] != "}" { j += 1 }
            let kind = (line as NSString).substring(with: m.range(at: 1))
            let name = (line as NSString).substring(with: m.range(at: 2))
            let conforms = (line as NSString).substring(with: m.range(at: 3))
            let isView = kind == "struct" && conforms.range(of: #"\bView\b|ViewModifier"#, options: .regularExpression) != nil
            if isView || (kind == "extension" && name == "View") {
                for k in i...min(j, lines.count - 1) where lines[k].contains("PondsModel.shared") && !lines[k].trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                    found.append((k + 1, name))
                }
            }
            i = j + 1
        }
        return found
    }

    @Test func noViewReadsThePondsModelSingleton() throws {
        var bad: [String] = []
        for url in Self.swiftFiles() where Self.allowlist[url.lastPathComponent] == nil {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (line, name) in Self.offendingViews(in: text) { bad.append("\(url.lastPathComponent):\(line) \(name)") }
        }
        #expect(bad.isEmpty, "A view reads @Environment(PondsModel.self), not PondsModel.shared: \(bad)")
    }

    @Test func everyAppModelInjectionAlsoInjectsThePondsModel() throws {
        var bad: [String] = []
        for url in Self.swiftFiles() {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                let t = line.trimmingCharacters(in: .whitespaces)
                if t.hasPrefix("//") || t.hasPrefix("///") { continue }
                guard line.contains(".environment(model)") || line.contains(".environment(AppModel.shared)") else { continue }
                if !line.lowercased().contains("pondsmodel") { bad.append("\(url.lastPathComponent):\(i + 1)") }
            }
        }
        #expect(bad.isEmpty, "A window root that injects AppModel must inject PondsModel too: \(bad)")
    }

    @Test func theScanTellsAViewFromANonView() {
        let view = "struct Foo: View {\n    var body: some View { Text(PondsModel.shared.name(key: \"a\")) }\n}\n"
        let model = "final class Foo {\n    func f() { _ = PondsModel.shared }\n}\n"
        let fixed = "struct Foo: View {\n    @Environment(PondsModel.self) private var pondsModel\n    var body: some View { Text(pondsModel.name(key: \"a\")) }\n}\n"
        #expect(Self.offendingViews(in: view).map(\.1) == ["Foo"])
        #expect(Self.offendingViews(in: model).isEmpty)
        #expect(Self.offendingViews(in: fixed).isEmpty)
    }
}
