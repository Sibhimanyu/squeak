import Foundation
import Testing

@testable import SqueakMacCore

/// Pin to top is for streams only (docs/specs/01-chat-status.md; planner call 4): a chat has no pin, a stream keeps its own
/// (`WorkspacePins`, the P shortcut). The app target is not importable here, so the chat pin is checked in its source.
@Suite struct ChatPinRemovedTests {
    static var appSources: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
    }

    @Test func noChatPinStateRemainsInTheApp() throws {
        let walker = try #require(FileManager.default.enumerator(at: Self.appSources, includingPropertiesForKeys: nil))
        var hits: [String] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for needle in ["togglePin(_ key: SessionKey)", "model.togglePin(", "model.pinned", "var pinned: Set<SessionKey>"] where text.contains(needle) {
                hits.append("\(url.lastPathComponent): \(needle)")
            }
        }
        #expect(hits.isEmpty, "\(hits)")
    }

    @Test func streamPinsStillWork() {
        var pins = WorkspacePins()
        pins.toggle("w1")
        #expect(pins.contains("w1"))
        pins.toggle("w1")
        #expect(!pins.contains("w1"))
        #expect(ShortcutRegistry.all.contains { $0.id == .pinRow && $0.chords == [KeyChord("P")] })
    }
}
