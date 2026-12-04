import CoreGraphics
import Testing
@testable import SqueakMacCore

@Suite struct DuckVisibilityTests {
    @Test func visibleByDefault() {
        #expect(DuckVisibility.isVisible(fullScreenFront: false, needsYou: false, userHidden: false))
        #expect(DuckVisibility.isVisible(fullScreenFront: false, needsYou: true, userHidden: false))
    }

    @Test func aFullScreenAppHidesItUnlessSomethingNeedsYou() {
        #expect(!DuckVisibility.isVisible(fullScreenFront: true, needsYou: false, userHidden: false))
        #expect(DuckVisibility.isVisible(fullScreenFront: true, needsYou: true, userHidden: false))
    }

    @Test func aHiddenDuckStaysHiddenEvenWhenSomethingNeedsYou() {
        for full in [false, true] {
            for needs in [false, true] {
                #expect(!DuckVisibility.isVisible(fullScreenFront: full, needsYou: needs, userHidden: true))
            }
        }
    }

    private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
    private let second = CGRect(x: 1440, y: 0, width: 1920, height: 1080)

    @Test func aWindowCoveringTheDisplayIsFullScreen() {
        let w = DuckVisibility.WindowInfo(ownerPID: 7, layer: 0, bounds: screen)
        #expect(DuckVisibility.isFullScreen(frontmostPID: 7, windows: [w], screens: [screen, second]))
    }

    @Test func aFullScreenWindowOnTheSecondDisplayCounts() {
        let w = DuckVisibility.WindowInfo(ownerPID: 7, layer: 0, bounds: second)
        #expect(DuckVisibility.isFullScreen(frontmostPID: 7, windows: [w], screens: [screen, second]))
    }

    @Test func aMaximisedWindowBelowTheMenuBarIsNotFullScreen() {
        let w = DuckVisibility.WindowInfo(ownerPID: 7, layer: 0, bounds: CGRect(x: 0, y: 25, width: 1440, height: 875))
        #expect(!DuckVisibility.isFullScreen(frontmostPID: 7, windows: [w], screens: [screen]))
    }

    @Test func onlyTheFrontmostAppsNormalWindowsCount() {
        let other = DuckVisibility.WindowInfo(ownerPID: 9, layer: 0, bounds: screen)
        let overlay = DuckVisibility.WindowInfo(ownerPID: 7, layer: 25, bounds: screen)
        #expect(!DuckVisibility.isFullScreen(frontmostPID: 7, windows: [other, overlay], screens: [screen]))
        #expect(!DuckVisibility.isFullScreen(frontmostPID: nil, windows: [other], screens: [screen]))
    }
}
