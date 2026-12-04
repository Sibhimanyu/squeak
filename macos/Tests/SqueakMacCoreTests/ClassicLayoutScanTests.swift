import Foundation
import Testing

/// The classic layout is deleted (DESIGN.md 8.12) and `MacLayoutPreference` with it. No source file may bring the name
/// back, so a classic branch cannot creep in.
@Suite struct ClassicLayoutScanTests {
    static func filesNamingThePreference() throws -> Set<String> {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        var found: Set<String> = []
        let walker = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        for case let url as URL in walker where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            let reads = text.split(separator: "\n", omittingEmptySubsequences: false).contains { line in
                !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") && line.contains("MacLayoutPreference")
            }
            if reads { found.insert(String(url.path.dropFirst(sources.path.count + 1))) }
        }
        return found
    }

    @Test func noSourceFileNamesTheDeletedLayoutPreference() throws {
        let found = try Self.filesNamingThePreference()
        #expect(found.isEmpty, "classic-layout preference is back in \(found.sorted())")
    }
}
