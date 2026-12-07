import Foundation
import Testing

@testable import SqueakMacCore

/// DESIGN.md "The one popover style": no arrowed system popover anywhere in the app. Every popover, picker, menu and toolbar
/// popout goes through `SqueakPopover.swift` (the sidebar menu's panel), so they cannot drift apart again.
@Suite struct OnePopoverStyleTests {
    private var sources: URL {
        URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
    }

    @Test func noSystemPopoverOrNSPopoverInTheApp() throws {
        let walker = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        var hits: [String] = []
        var seen = 0
        for case let url as URL in walker where url.pathExtension == "swift" {
            seen += 1
            let code = try String(contentsOf: url, encoding: .utf8).split(separator: "\n", omittingEmptySubsequences: false)
                .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            for line in code {
                for needle in [".popover(", "NSPopover()", "NSPopover "] where line.contains(needle) { hits.append("\(url.lastPathComponent): \(needle)") }
            }
        }
        #expect(seen > 50)
        #expect(hits.isEmpty, "\(hits)")
    }

    @Test func chromeMatchesTheSidebarMenu() throws {
        let text = try String(contentsOf: sources.appendingPathComponent("SqueakPopover.swift"), encoding: .utf8)
        #expect(text.contains("static let radius: CGFloat = SqueakPanelStyle.radius"))
        #expect(text.contains("static let row: CGFloat = 34"))
        #expect(text.contains("Theme.surface"))
        #expect(text.contains("strokeBorder(Theme.line, lineWidth: 1)"))
    }

    @Test func toolPopoutsOpenThroughThePopoutPresenter() throws {
        let host = try String(contentsOf: sources.appendingPathComponent("WorkPane/ToolPopoutHost.swift"), encoding: .utf8)
        #expect(host.contains(".squeakPopout("))
        #expect(host.contains("PopoutSize.desired"))
    }
}
