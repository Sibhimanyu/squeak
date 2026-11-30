import CoreGraphics
import Foundation

/// The hover preview of an image chip (docs/specs/15-image-chips.md): the delay, the size the picture is drawn at, and the
/// words under it. Pure, so the timing and the maths are tested without a window.
public enum ImageHoverPreview {
    /// How long the pointer rests on a chip before the preview shows.
    public static let delay: TimeInterval = 0.3
    /// The preview card's width (the mock's 240 pt).
    public static let width: CGFloat = 240
    /// The card's padding all round; the picture is the width less this on both sides.
    public static let padding: CGFloat = 6
    /// A tall picture is held to this height so the card never fills the window.
    public static let maxImageHeight: CGFloat = 260

    /// The width the picture is drawn at.
    public static var imageWidth: CGFloat { width - 2 * padding }

    /// When the pointer entered, and whether the delay has passed. The view feeds it the clock, so a test can too.
    public struct Timer: Equatable, Sendable {
        public private(set) var enteredAt: TimeInterval?
        public init() {}

        public mutating func enter(at now: TimeInterval) { enteredAt = now }
        public mutating func exit() { enteredAt = nil }
        public func isShown(at now: TimeInterval) -> Bool {
            guard let enteredAt else { return false }
            return now - enteredAt >= delay
        }
    }

    /// The size the picture is drawn at: the card's inner width, aspect kept, held to `maxImageHeight`, and never larger
    /// than the picture's own pixels. An unknown size draws as a 3:2 frame.
    public static func fitSize(pixelWidth: Int, pixelHeight: Int) -> CGSize {
        guard pixelWidth > 0, pixelHeight > 0 else { return CGSize(width: imageWidth, height: imageWidth * 2 / 3) }
        let w = CGFloat(pixelWidth), h = CGFloat(pixelHeight)
        let scale = min(imageWidth / w, maxImageHeight / h, 1)
        return CGSize(width: w * scale, height: h * scale)
    }

    /// "1284 × 802 px", or nothing when the size is unknown.
    public static func sizeLabel(pixelWidth: Int, pixelHeight: Int) -> String {
        guard pixelWidth > 0, pixelHeight > 0 else { return "" }
        return "\(pixelWidth) \u{00D7} \(pixelHeight) px"
    }

    /// "name · 1284 × 802 px" in one line (the card shows the two on separate lines, like the mock).
    public static func label(name: String, pixelWidth: Int, pixelHeight: Int) -> String {
        let size = sizeLabel(pixelWidth: pixelWidth, pixelHeight: pixelHeight)
        return size.isEmpty ? name : "\(name) \u{00B7} \(size)"
    }

    /// The gap between the chip and the card, above or below.
    public static let gap: CGFloat = 8
    /// The name and size lines under the picture, with their padding.
    public static let captionHeight: CGFloat = 36

    public enum Placement: Equatable, Sendable { case above, below }

    /// The card's height for a picture drawn `imageHeight` tall.
    public static func cardHeight(imageHeight: CGFloat) -> CGFloat { imageHeight + captionHeight + 2 * padding }

    /// Above the chip unless the card would run under the top edge (`topInset`: the header and tab strip, window
    /// coordinates), then below it with the same gap.
    public static func placement(chipTop: CGFloat, cardHeight: CGFloat, topInset: CGFloat) -> Placement {
        chipTop - cardHeight - gap < topInset ? .below : .above
    }
}
