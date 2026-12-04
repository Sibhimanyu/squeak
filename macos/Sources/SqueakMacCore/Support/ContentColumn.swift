import Foundation

/// The one width rule for the centre column: the Room's feed and composer and the chat tab's transcript and composer. It is
/// `Tokens.Workbench.contentWidth` (780) centred with a gutter on both sides when it fits; narrower, it shrinks to fit down to
/// `minimum`; below that it stays at `minimum` and the pane is left to scroll or clip, never to overlap the rail.
public enum ContentColumn {
    public static var ideal: Double { Tokens.Workbench.contentWidth }
    public static let minimum: Double = 560
    public static var gutter: Double { Tokens.Workbench.readingInsetMin }

    /// The pane the column lives in: what the window leaves after the sidebar, less the right rail while it is open.
    public static func available(pane: Double, rail: Double = 0) -> Double { max(0, pane - max(0, rail)) }

    /// The column's width in `available` points with `gutter` kept on each side.
    public static func width(available: Double, gutter: Double = ContentColumn.gutter) -> Double {
        guard available.isFinite else { return ideal }
        return min(ideal, max(minimum, (available - 2 * gutter).rounded(.down)))
    }

    /// The most a view holding the column and its gutters may take: the column plus a gutter on each side. An unmeasured pane
    /// (zero) gets the ideal, so the first layout never collapses.
    public static func frameMax(available: Double, gutter: Double = ContentColumn.gutter) -> Double {
        available > 1 ? width(available: available, gutter: gutter) + 2 * gutter : ideal + 2 * gutter
    }
}
