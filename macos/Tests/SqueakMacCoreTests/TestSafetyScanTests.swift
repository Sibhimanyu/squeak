import Foundation
import Testing

/// Tests never touch the owner's real machine (docs/agents/testing.md): no `UserDefaults.standard` (the real app's
/// preferences), no real home directory (no `~` expansion, `$HOME` or Application Support lookups). Use
/// `TestSandbox.makeTempDirectory()` and `UserDefaults(suiteName:)` with a unique name (`TestSandbox.makeDefaults()`).
@Suite struct TestSafetyScanTests {
    /// Files that may name these APIs, each with why. This file holds the patterns and the helper documents them.
    private static let allowedFiles: [String: String] = [
        "TestSafetyScanTests.swift": "holds the forbidden patterns",
        "TestSandbox.swift": "documents the rule in a comment",
    ]

    private static let forbidden = [
        "UserDefaults.standard",
        "NSHomeDirectory()",
        "homeDirectoryForCurrentUser",
        "URL.homeDirectory",
        // A "~/..." path expanded at test time is the real home: ChatAppendBenchmarkTests read the live native.db that way.
        "expandingTildeInPath",
        "NSUserName()",
        "getenv(\"HOME\")",
        "environment[\"HOME\"]",
        "applicationSupportDirectory",
    ]

    private static var testsRoot: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    }

    @Test func noTestUsesTheRealHomeOrStandardDefaults() throws {
        let files = try #require(FileManager.default.enumerator(at: Self.testsRoot, includingPropertiesForKeys: nil))
        var offenders: [String] = []
        var scanned = 0
        for case let url as URL in files where url.pathExtension == "swift" {
            scanned += 1
            guard Self.allowedFiles[url.lastPathComponent] == nil else { continue }
            for (n, line) in try String(contentsOf: url, encoding: .utf8).components(separatedBy: "\n").enumerated() {
                for pattern in Self.forbidden where line.contains(pattern) {
                    offenders.append("\(url.lastPathComponent):\(n + 1) \(pattern)")
                }
            }
        }
        #expect(scanned > 50)
        #expect(
            offenders.isEmpty,
            "Tests must use TestSandbox.makeTempDirectory() / UserDefaults(suiteName:) with a unique name: \(offenders)"
        )
    }

    @Test func theSandboxHelperGivesFreshDirectoriesAndIsolatedDefaults() throws {
        let one = try TestSandbox.makeTempDirectory()
        let two = try TestSandbox.makeTempDirectory()
        defer { TestSandbox.remove(one); TestSandbox.remove(two) }
        #expect(one != two)
        #expect(FileManager.default.fileExists(atPath: one.path))
        #expect(one.path.hasPrefix(FileManager.default.temporaryDirectory.path))

        let (defaults, remove) = TestSandbox.makeDefaults()
        defer { remove() }
        defaults.set("x", forKey: "k")
        #expect(UserDefaults(suiteName: "squeak.test.other")?.string(forKey: "k") == nil)
    }
}
