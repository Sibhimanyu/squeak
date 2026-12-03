import Foundation
import Testing

@testable import SqueakMacCore

// The Duck subheader's Stream chips never clip: as many as fit, then "+N" for the rest.

@Suite struct StreamChipFitTests {
    private let spacing = 4.0
    private let plus = 36.0

    @Test func everyChipShowsWhenTheyAllFit() {
        #expect(StreamChipFit.visibleCount(widths: [100, 100], overflowWidth: plus, spacing: spacing, available: 204) == 2)
        #expect(StreamChipFit.visibleCount(widths: [100], overflowWidth: plus, spacing: spacing, available: 100) == 1)
    }

    @Test func whenTheyDoNotFitTheFirstOnesShowAndThePlusChipHasRoom() {
        // Four chips of 100 need 412; at 300 two fit with the +N (100 + 4 + 100 + 4 + 36 = 244; a third would need 348).
        let shown = StreamChipFit.visibleCount(widths: [100, 100, 100, 100], overflowWidth: plus, spacing: spacing, available: 300)
        #expect(shown == 2)
        #expect(StreamChipFit.overflowLabel(hidden: 4 - shown) == "+2")
    }

    @Test func theRowNeverExceedsItsWidth() {
        let widths = [180.0, 140, 90, 220, 60, 130]
        for available in stride(from: 1.0, through: 900.0, by: 7) {
            let n = StreamChipFit.visibleCount(widths: widths, overflowWidth: plus, spacing: spacing, available: available)
            let shown = widths.prefix(n)
            let row = shown.reduce(0, +) + spacing * Double(max(0, shown.count - 1)) + (n < widths.count ? (n > 0 ? spacing : 0) + plus : 0)
            #expect(row <= available || n == 0, "available \(available) showed \(n) at \(row)")
        }
    }

    @Test func nothingFittingLeavesOnlyThePlusChip() {
        #expect(StreamChipFit.visibleCount(widths: [300, 300], overflowWidth: plus, spacing: spacing, available: 200) == 0)
    }

    @Test func unmeasuredShowsEverythingAndNoChipsShowsNone() {
        #expect(StreamChipFit.visibleCount(widths: [100, 100], overflowWidth: plus, spacing: spacing, available: 0) == 2)
        #expect(StreamChipFit.visibleCount(widths: [0, 100], overflowWidth: plus, spacing: spacing, available: 50) == 2)
        #expect(StreamChipFit.visibleCount(widths: [], overflowWidth: plus, spacing: spacing, available: 500) == 0)
    }
}
