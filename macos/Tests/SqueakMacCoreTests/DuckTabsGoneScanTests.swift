import Foundation
import Testing

/// Source scan (the house pattern, see `DuckOpenScanTests`): a Duck is never a tab. The Duck tab and its machinery stay gone, and
/// the keys that went with it (Sessions ⌘1-9, Reopen Tab ⇧⌘T) do not come back.
@Suite("A Duck is never a tab: source scan")
struct DuckTabsGoneScanTests {
    private static let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../Sources").standardized

    private static func swiftFiles() throws -> [URL] {
        let walker = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        return walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    }

    @Test func noDuckTabMachineryRemains() throws {
        let files = try Self.swiftFiles()
        #expect(!files.isEmpty)
        let tokens = [
            "TabItem.duck(", "DuckTabPolicy", "registerTab", "reopenTab", "duckCloseOverlay", "hasDuckTab", "openDuckIds", "streamThreads",
            "closeDuckTab", "pendingTabOpens", "resumableOpenChat", "openDuckOnShow", "PondOriginStack", "WorkbenchTabs.Overlay",
            "PondTabStatus", "PondDucklingTab", "DuckSubheader", "showsDuckSubheader", "toParentDuck", "selectDuck(", "ClosedTabs",
        ]
        for token in tokens {
            var hits: [String] = []
            for f in files where try String(contentsOf: f, encoding: .utf8).contains(token) { hits.append(f.lastPathComponent) }
            #expect(hits.isEmpty, "\(token) is back in \(hits)")
        }
    }

    @Test func theTabItemKindHasNoDuckOrDucklingCase() throws {
        let tabItem = try String(contentsOf: Self.sources.appendingPathComponent("SqueakMacCore/Policy/TabItem.swift"), encoding: .utf8)
        let line = try #require(tabItem.split(separator: "\n").first { $0.contains("enum Kind") })
        #expect(!line.contains("duck"), "TabItem.Kind has a Duck case again: \(line)")
    }

    @Test func theSessionsShortcutsAreGone() throws {
        let registry = try String(contentsOf: Self.sources.appendingPathComponent("SqueakMacCore/Policy/ShortcutRegistry.swift"), encoding: .utf8)
        #expect(!registry.contains("openSession") && !registry.contains("Reopen closed tab"))
        let router = try String(contentsOf: Self.sources.appendingPathComponent("SqueakMac/KeyRouter.swift"), encoding: .utf8)
        #expect(!router.contains(".session(") && !router.contains("reopenTab"))
        let app = try String(contentsOf: Self.sources.appendingPathComponent("SqueakMac/SqueakMacApp.swift"), encoding: .utf8)
        #expect(!app.contains("ForEach(0..<9"), "the ⌘1-9 Sessions items are back in the menu")
    }
}
