import CoreGraphics
import Testing
@testable import SqueakMacCore

@Suite struct SuggestionPlacementTests {
    @Test func opensUpwardWhenItFitsAbove() {
        let p = SuggestionPlacement.resolve(spaceAbove: 600, spaceBelow: 40, contentHeight: 250)
        #expect(p.direction == .up)
        #expect(p.maxHeight == 250)
    }

    @Test func composerAtTheBottomNeverOpensDownward() {
        let p = SuggestionPlacement.resolve(spaceAbove: 300, spaceBelow: 20, contentHeight: 400)
        #expect(p.direction == .up)
        let expected: CGFloat = 286
        #expect(p.maxHeight == expected)
    }

    @Test func listIsClampedInsideTheComposer() {
        #expect(SuggestionPlacement.originX(triggerX: -12, anchorWidth: 700, popupWidth: 320) == 0)
        #expect(SuggestionPlacement.originX(triggerX: 650, anchorWidth: 700, popupWidth: 320) == 380)
        #expect(SuggestionPlacement.originX(triggerX: 50, anchorWidth: 200, popupWidth: 200) == 0)
        #expect(SuggestionPlacement.originX(triggerX: nil, anchorWidth: 700, popupWidth: 320) == 0)
    }

}
