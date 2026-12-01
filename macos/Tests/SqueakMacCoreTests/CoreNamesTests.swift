import Foundation
import Testing

/// Core must not name the product of one add-on in code (06.4a). The host app's identity is add-on data
/// (`provider == "conductor"` on the wire), so it may sit in string literals and comments, never in an identifier.
@Suite struct CoreNamesTests {
    /// Identifiers in Core that may keep the word, each with why. Empty on purpose: add to it only with a reason.
    private static let allowedIdentifiers: Set<String> = []

    @Test func coreHasNoProductNamedIdentifiers() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMacCore")
        let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var offenders: [String] = []
        var scanned = 0
        for case let url as URL in files where url.pathExtension == "swift" {
            scanned += 1
            for (n, raw) in try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n").enumerated() {
                var line = raw.replacingOccurrences(of: #""(\\.|[^"\\])*""#, with: "\"\"", options: .regularExpression)
                line = line.replacingOccurrences(of: #"//.*"#, with: "", options: .regularExpression)
                for m in line.matches(of: /\w*[Cc]onductor\w*/) where !Self.allowedIdentifiers.contains(String(m.output)) {
                    offenders.append("\(url.lastPathComponent):\(n + 1) \(m.output)")
                }
            }
        }
        #expect(scanned > 50)
        #expect(offenders.isEmpty, "Product-named identifiers in SqueakMacCore: \(offenders)")
    }
}
