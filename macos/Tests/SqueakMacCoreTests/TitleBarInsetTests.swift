import Foundation
import Testing

@testable import SqueakMacCore

// docs/specs/23-ui-polish.md item 2: one place decides how much of a page's top bar the title bar's own controls
// (traffic lights, sidebar toggle, back and forward arrows) take at the left.
struct TitleBarInsetTests {
    // bar padding 12 + toggle 28 + arrows reserve 64 (arrows 28 + 4 + 28, and 4 after the toggle)
    private let controls = 12.0 + 28 + 64

    @Test func sidebarShownTakesNothingFromTheCentreBar() {
        for (full, lights) in [(false, false), (true, false), (true, true)] {
            #expect(TitleBarInset.leading(fullScreen: full, lightsRevealed: lights, sidebarShown: true) == 0)
        }
    }

    @Test func windowedReservesLightsToggleAndArrows() {
        #expect(TitleBarInset.leading(fullScreen: false, lightsRevealed: false, sidebarShown: false) == 70 + controls)
        #expect(TitleBarInset.leading(fullScreen: false, lightsRevealed: true, sidebarShown: false) == 70 + controls)
    }

    @Test func fullScreenReservesLightsOnlyWhileRevealed() {
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: false, sidebarShown: false) == controls)
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: true, sidebarShown: false) == 70 + controls)
    }

    @Test func aBarsOwnPaddingIsSubtractedNeverNegative() {
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: false, sidebarShown: false, barPadding: 16) == controls - 16)
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: false, sidebarShown: true, barPadding: 16) == 0)
    }

    @Test func arrowsSitAfterTheToggleWhenTheSidebarIsHidden() {
        #expect(TitleBarInset.arrowsX(fullScreen: true, lightsRevealed: false, sidebarShown: false) == 12 + 28 + 4)
        #expect(TitleBarInset.arrowsX(fullScreen: true, lightsRevealed: false, sidebarShown: true) == 12 + 4)
        #expect(TitleBarInset.arrowsX(fullScreen: true, lightsRevealed: true, sidebarShown: false) == 70 + 12 + 28 + 4)
    }

    @Test func theBarEndsExactlyAtTheArrowsRightEdge() {
        let arrowsEnd = TitleBarInset.arrowsX(fullScreen: true, lightsRevealed: true, sidebarShown: false) + 28 + 4 + 28
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: true, sidebarShown: false) == arrowsEnd)
    }

    /// No view adds the clearance, toggle or arrows itself: only `TitleBarInset` may name them.
    @Test func noViewComputesItsOwnInset() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let files = try #require(FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil))
        var hits: [String] = []
        for case let url as URL in files where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                let code = line.components(separatedBy: "//").first ?? line
                if code.contains("PaneToggle.clearance") || code.contains("WorkbenchNavigation.reserve") {
                    hits.append("\(url.lastPathComponent):\(i + 1)")
                }
            }
        }
        #expect(hits.isEmpty, "views compute their own title-bar inset: \(hits)")
    }
}
