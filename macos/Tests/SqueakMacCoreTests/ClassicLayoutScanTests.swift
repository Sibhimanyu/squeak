import Foundation
import Testing

/// The classic layout is deleted (DESIGN.md 8.12). `MacLayoutPreference` is a constant kept only for the Room's own files,
/// which another lane still has to clean. No other source file may read it, so a classic branch cannot creep back.
/// The list only ever shrinks: when a file leaves it, remove the line; when the list is empty, delete `MacLayoutPreference`.
@Suite struct ClassicLayoutScanTests {
    static let allowlist: Set<String> = [
        "SqueakMac/PondRoomView.swift",
        "SqueakMac/Room/RoomComposer.swift",
        "SqueakMac/Room/RoomHeader.swift",
    ]

    static func filesReadingThePreference() throws -> Set<String> {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        var found: Set<String> = []
        let walker = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        for case let url as URL in walker where url.pathExtension == "swift" {
            if url.lastPathComponent == "MacLayoutPreference.swift" { continue }
            let text = try String(contentsOf: url, encoding: .utf8)
            let reads = text.split(separator: "\n", omittingEmptySubsequences: false).contains { line in
                !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") && line.contains("MacLayoutPreference")
            }
            if reads { found.insert(String(url.path.dropFirst(sources.path.count + 1))) }
        }
        return found
    }

    @Test func onlyTheRoomFilesStillReadTheLayoutPreference() throws {
        let found = try Self.filesReadingThePreference()
        #expect(found.subtracting(Self.allowlist).isEmpty, "classic-layout read in \(found.subtracting(Self.allowlist).sorted())")
        #expect(Self.allowlist.subtracting(found).isEmpty, "no longer reads it, remove from allowlist: \(Self.allowlist.subtracting(found).sorted())")
    }
}
