import Foundation
import Testing

/// The Mac app's views name the place kind and the host, not one add-on's product (06.4b). The host app's identity is
/// add-on data (`provider == "conductor"` on the wire), so it may sit in string literals and comments, never in an
/// identifier. This scans `Sources/SqueakMac`; it must not scan or edit `Addons/`.
@Suite struct AppViewNamesTests {
    /// Identifiers in the app target that may keep the word, each with why. Empty on purpose: add only with a reason.
    private static let allowedIdentifiers: Set<String> = []

    @Test func appViewsHaveNoProductNamedIdentifiers() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        var offenders: [String] = []
        var scanned = 0
        for case let url as URL in files where url.pathExtension == "swift" {
            scanned += 1
            var inBlock = false  // inside a multi-line string literal: data, like any string
            for (n, raw) in try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n").enumerated() {
                if raw.components(separatedBy: "\"\"\"").count % 2 == 0 { inBlock.toggle(); continue }
                if inBlock { continue }
                var line = raw.replacingOccurrences(of: #""(\\.|[^"\\])*""#, with: "\"\"", options: .regularExpression)
                line = line.replacingOccurrences(of: #"//.*"#, with: "", options: .regularExpression)
                for m in line.matches(of: /\w*[Cc]onductor\w*/) where !Self.allowedIdentifiers.contains(String(m.output)) {
                    offenders.append("\(url.lastPathComponent):\(n + 1) \(m.output)")
                }
            }
        }
        #expect(scanned > 50)
        #expect(offenders.isEmpty, "Product-named identifiers in SqueakMac: \(offenders)")
    }

    @Test func noConductorWorkspaceAnywhereInTheApp() throws {
        let root = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let files = try #require(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
        for case let url as URL in files where url.pathExtension == "swift" {
            #expect(!(try String(contentsOf: url, encoding: .utf8)).contains("conductorWorkspace"), "\(url.lastPathComponent)")
        }
    }
}
