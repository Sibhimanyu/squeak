import Foundation
import Testing
@testable import SqueakMacCore

// docs/specs/15-image-chips.md: hovering an image chip shows a preview after about 300 ms, 240 pt wide, aspect kept, with the
// file name and pixel size; it hides when the pointer leaves.
struct ImageHoverPreviewTests {
    @Test func theDelayIsAbout300Milliseconds() {
        #expect(ImageHoverPreview.delay == 0.3)
        #expect(ImageHoverPreview.width == 240)
    }

    @Test func shownOnlyAfterTheDelay() {
        var timer = ImageHoverPreview.Timer()
        timer.enter(at: 10)
        #expect(!timer.isShown(at: 10))
        #expect(!timer.isShown(at: 10.29))
        #expect(timer.isShown(at: 10.3))
        #expect(timer.isShown(at: 12))
    }

    @Test func leavingBeforeTheDelayNeverShows() {
        var timer = ImageHoverPreview.Timer()
        timer.enter(at: 10)
        timer.exit()
        #expect(!timer.isShown(at: 10.1))
        #expect(!timer.isShown(at: 11))
    }

    @Test func leavingAfterTheDelayHides() {
        var timer = ImageHoverPreview.Timer()
        timer.enter(at: 10)
        #expect(timer.isShown(at: 10.5))
        timer.exit()
        #expect(!timer.isShown(at: 10.6))
    }

    @Test func enteringAgainRestartsTheDelay() {
        var timer = ImageHoverPreview.Timer()
        timer.enter(at: 10)
        timer.exit()
        timer.enter(at: 11)
        #expect(!timer.isShown(at: 11.2))
        #expect(timer.isShown(at: 11.3))
    }

    @Test func aWideImageFitsTheWidth() {
        let s = ImageHoverPreview.fitSize(pixelWidth: 1284, pixelHeight: 802)
        #expect(s.width == 228)
        #expect(abs(s.height - 228 * 802 / 1284) < 0.001)
    }

    @Test func aTallImageIsCappedAndKeepsItsAspect() {
        let s = ImageHoverPreview.fitSize(pixelWidth: 400, pixelHeight: 2000)
        #expect(s.height == ImageHoverPreview.maxImageHeight)
        #expect(abs(s.width / s.height - 0.2) < 0.001)
    }

    @Test func aSquareImageFitsTheWidth() {
        let s = ImageHoverPreview.fitSize(pixelWidth: 500, pixelHeight: 500)
        #expect(s.width == 228)
        #expect(s.height == 228)
    }

    @Test func aSmallImageIsNotBlownUp() {
        let s = ImageHoverPreview.fitSize(pixelWidth: 64, pixelHeight: 32)
        #expect(s.width == 64)
        #expect(s.height == 32)
    }

    @Test func aMissingSizeStillHasASize() {
        let s = ImageHoverPreview.fitSize(pixelWidth: 0, pixelHeight: 0)
        #expect(s.width == 228)
        #expect(s.height > 0)
    }

    @Test func theLabelIsTheNameAndThePixelSize() {
        #expect(ImageHoverPreview.sizeLabel(pixelWidth: 1284, pixelHeight: 802) == "1284 \u{00D7} 802 px")
        #expect(ImageHoverPreview.sizeLabel(pixelWidth: 0, pixelHeight: 0) == "")
        #expect(ImageHoverPreview.label(name: "speaker-labels.png", pixelWidth: 1284, pixelHeight: 802)
            == "speaker-labels.png \u{00B7} 1284 \u{00D7} 802 px")
        #expect(ImageHoverPreview.label(name: "a.png", pixelWidth: 0, pixelHeight: 0) == "a.png")
    }

    @Test func theChipUsesTheSharedModifier() throws {
        let file = URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac/ImageChip.swift")
        let text = try String(contentsOf: file, encoding: .utf8)
        #expect(text.contains(".imageHoverPreview("))
    }

    @Test func theCardGoesAboveWhenItFits() {
        #expect(ImageHoverPreview.placement(chipTop: 500, cardHeight: 200, topInset: 80) == .above)
        #expect(ImageHoverPreview.placement(chipTop: 288, cardHeight: 200, topInset: 80) == .above)
    }

    @Test func theCardGoesBelowWhenItWouldBeClippedAtTheTop() {
        #expect(ImageHoverPreview.placement(chipTop: 287, cardHeight: 200, topInset: 80) == .below)
        #expect(ImageHoverPreview.placement(chipTop: 100, cardHeight: 200, topInset: 80) == .below)
    }

    @Test func theCardHeightIsThePictureAndItsCaption() {
        #expect(ImageHoverPreview.cardHeight(imageHeight: 100) == 100 + ImageHoverPreview.captionHeight + 12)
    }
}
