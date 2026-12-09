import Foundation
import Testing

@testable import SqueakMacCore

// docs/specs/23-ui-polish.md item 2: one place decides how much of a page's top bar the title bar's own controls
// (traffic lights, sidebar toggle, back and forward arrows) take at the left.
struct TitleBarInsetTests {
    // bar padding 12 + toggle 28 + arrows reserve 64 (arrows 28 + 4 + 28, and 4 after the toggle)
    private let controls = 12.0 + 28 + 64

    @Test func windowedReservesLightsToggleAndArrows() {
        #expect(TitleBarInset.leading(fullScreen: false, lightsRevealed: false, sidebarShown: false) == 70 + controls)
        #expect(TitleBarInset.leading(fullScreen: false, lightsRevealed: true, sidebarShown: false) == 70 + controls)
    }

    @Test func fullScreenReservesLightsOnlyWhileRevealed() {
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: false, sidebarShown: false) == controls)
        #expect(TitleBarInset.leading(fullScreen: true, lightsRevealed: true, sidebarShown: false) == 70 + controls)
    }

}
