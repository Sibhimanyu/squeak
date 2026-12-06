import Foundation

// The Canvas popout's thumbnail grid (DESIGN.md "Toolbar popouts"): how many tiles fit a row, and where each kind's picture
// comes from. Pure: the view draws the tiles and decodes the pictures off the main thread.

public enum CanvasGrid {
    public static let sidePadding = 12.0
    public static let gap = 10.0
    /// A tile is never narrower than this; two or three of them make a row.
    public static let minTile = 124.0
    public static let columnRange = 2...3

    /// Tiles per row for a list `width` wide: as many as fit, never fewer than two nor more than three.
    public static func columns(width: Double) -> Int {
        let inner = max(0, width - 2 * sidePadding)
        let fit = Int((inner + gap) / (minTile + gap))
        return min(columnRange.upperBound, max(columnRange.lowerBound, fit))
    }

    /// One tile's width when the row is `columns` tiles across `width`.
    public static func tileWidth(width: Double, columns: Int) -> Double {
        let inner = max(0, width - 2 * sidePadding)
        return max(0, (inner - gap * Double(columns - 1)) / Double(columns))
    }

    /// The picture's height: a 4:3 frame.
    public static func thumbHeight(tileWidth: Double) -> Double { (tileWidth * 0.75).rounded() }

    /// The items in rows of `columns` (the last row may be short).
    public static func rows<T>(_ items: [T], columns: Int) -> [[T]] {
        guard columns > 0 else { return [] }
        return stride(from: 0, to: items.count, by: columns).map { Array(items[$0..<min($0 + columns, items.count)]) }
    }

    /// Where a tile's picture comes from.
    public enum Source: Equatable, Sendable {
        /// The file itself, decoded small (ImageIO).
        case imageFile
        /// The system's preview of the file (PDF page, slide, document, video frame).
        case preview
        /// No picture to make: the kind's icon on a quiet tile.
        case icon
    }

    public static func source(for kind: ArtifactKind) -> Source {
        switch kind {
        case .image: .imageFile
        case .pdf, .psd, .ai, .svg, .slides, .doc, .video: .preview
        case .page, .audio, .canvas, .other: .icon
        }
    }

    /// The line under a tile's name: how long ago it changed ("now", "3h ago", "2d ago").
    public static func ageLine(_ modifiedAt: Date, now: Date = Date()) -> String {
        let age = PickerRows.age(modifiedAt, now: now)
        return age == "now" ? age : "\(age) ago"
    }

    /// The cache key of a picture: the file and when it last changed, so an edited file never shows its old picture.
    public static func cacheKey(path: String, modifiedAt: Date, pixels: Int) -> String {
        "\(path)|\(Int(modifiedAt.timeIntervalSince1970))|\(pixels)"
    }
}
