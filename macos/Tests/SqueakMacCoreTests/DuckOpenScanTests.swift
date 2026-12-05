import Foundation
import Testing

/// Source scans (the house pattern, see `DuckTabCloseTests`): a Duck is opened one way, `AppModel.openDuck` (zoomed in its own Pond's
/// Room), so the tab-opening paths and the click route that fell back to a tab stay gone, and the rows that list Ducks call it.
@Suite("A Duck opens one way: source scan")
struct DuckOpenScanTests {
    private static let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../Sources").standardized

    private static func swiftFiles() throws -> [URL] {
        let walker = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        return walker.compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    }

    private static func text(_ relative: String) throws -> String {
        try String(contentsOf: sources.appendingPathComponent(relative), encoding: .utf8)
    }

    @Test func noTabFallbackRemains() throws {
        let files = try Self.swiftFiles()
        #expect(!files.isEmpty)
        for token in ["openAsTab", "zoomInRoom:", "DuckClickRoute", "openDuckFromSidebar", "zoomDuckInRoom"] {
            var hits: [String] = []
            for f in files where try String(contentsOf: f, encoding: .utf8).contains(token) { hits.append(f.lastPathComponent) }
            #expect(hits.isEmpty, "\(token) is back in \(hits)")
        }
    }

    @Test func theRowsThatListDucksCallOpenDuck() throws {
        for file in ["SqueakMac/WorkbenchSidebar.swift", "SqueakMac/StreamSidebarRows.swift", "SqueakMac/Ponds/PondDashboard.swift"] {
            let s = try Self.text(file)
            #expect(s.contains("openDuck(") || s.contains("openFromPond("), "\(file) does not open a Duck through openDuck")
            #expect(!s.contains("model.select("), "\(file) selects a chat directly")
        }
        #expect(try Self.text("SqueakMac/WorkbenchSidebar.swift").contains("model.openDuck(session, from:"))
        #expect(try Self.text("SqueakMac/StreamSidebarRows.swift").contains("model.openDuck(key, from:"))
    }

    /// `select` hands a Duck's key to `openDuck`, and only the item flows use the setter that does not.
    @Test func selectRedirectsAndOnlyItemFlowsBypassIt() throws {
        let model = try Self.text("SqueakMac/AppModel.swift")
        #expect(model.contains("openDuck(s, from: \"select\")"))
        var bypass: [String] = []
        for f in try Self.swiftFiles() where try String(contentsOf: f, encoding: .utf8).contains("selectChatPage(") { bypass.append(f.lastPathComponent) }
        #expect(Set(bypass) == ["AppModel.swift", "AppModel+Canvas.swift", "AppModel+RoomZoom.swift"])
    }
}
