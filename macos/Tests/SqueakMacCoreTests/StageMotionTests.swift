import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct StageMotionTests {
    // MARK: Chip geometry

    @Test func theLayerGrowsOnlyOutOfAChipThatIsOnScreen() {
        let id = StageChipID.artifact(cardId: "c", artifactId: "a")
        #expect(StageGeometry.growsFromChip(chip: id, mounted: [id]))
        #expect(!StageGeometry.growsFromChip(chip: id, mounted: []))
        #expect(!StageGeometry.growsFromChip(chip: nil, mounted: [id]))
    }

    @Test func escShrinksOntoTheChipWhileItIsOnScreenElseFades() {
        let id = StageChipID.artifact(cardId: "c", artifactId: "a")
        #expect(StageGeometry.leaving(chip: id, mounted: [id]) == .shrink)
        // The chip scrolled away (or the Room's row is gone): a fade.
        #expect(StageGeometry.leaving(chip: id, mounted: []) == .fade)
        #expect(StageGeometry.leaving(chip: nil, mounted: [id]) == .fade)
    }

    // MARK: The bar grows into the drawer

    @Test func theCardGrowsFromTheBarToTheDrawerAndNothingResizesTheChat() {
        let window = 800.0, chrome = 130.0
        #expect(StageMorph.chatHeight(fraction: 0, window: window, chrome: chrome) == 0)
        let final = StageMorph.finalChatHeight(window: window, chrome: chrome)
        #expect(final == 800 * 0.45 - 130)
        #expect(StageMorph.chatHeight(fraction: StageDrawer.fraction, window: window, chrome: chrome) == final)
        // The card (chrome + chat) is exactly the drawer's height when open.
        #expect(chrome + final == window * StageDrawer.fraction)
        let mid = StageMorph.chatHeight(fraction: StageDrawer.fraction / 2, window: window, chrome: chrome)
        #expect(abs(mid - final / 2) < 0.0001)
    }

    @Test func theMorphNeverGoesPastClosedOrOpen() {
        #expect(StageMorph.progress(fraction: -1) == 0)
        #expect(StageMorph.progress(fraction: 5) == 1)
        #expect(StageMorph.progress(fraction: .nan) == 0)
        #expect(StageMorph.finalChatHeight(window: 100, chrome: 500) == 0)
        #expect(StageMorph.chatHeight(fraction: 0.2, window: 100, chrome: 500) == 0)
    }

    // MARK: The toolbar

    // MARK: Chips

}
