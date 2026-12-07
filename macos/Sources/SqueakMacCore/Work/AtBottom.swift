import Foundation

/// The one rule for "the newest end is in view", shared by the Room, the Duck thread panel and the chat transcript
/// (`TranscriptFollow` asks it too). It is a pure function of the scroll geometry at the moment it is asked, so a relayout cannot
/// leave it stuck: the old Room kept a 1 pt sentinel whose `onDisappear` fired during a relayout while the sentinel was still
/// visible, and nothing set it back ("Jump to latest" while at the bottom). Callers ask again on every scroll, every content-size
/// change and every viewport change.
public enum AtBottom {
    /// How far above the true end still counts as the end (a rubber-band or a rounded row height): a few points.
    public static let tolerance: Double = 8

    /// `offset`: the scroll position of the viewport's top edge (0 at the very top). `content`: the full content height.
    /// `viewport`: the visible height. Content that fits in the viewport is always at the bottom, and so is an overscroll
    /// past the end. An unmeasured viewport or content (0, NaN) says "at the bottom": a view that has not laid out starts there.
    public static func isAtBottom(offset: Double, content: Double, viewport: Double, tolerance: Double = AtBottom.tolerance) -> Bool {
        guard viewport > 0, content > 0, offset.isFinite, content.isFinite, viewport.isFinite else { return true }
        if content <= viewport + max(0, tolerance) { return true }
        return isAtBottom(distanceFromBottom: content - viewport - offset, tolerance: tolerance)
    }

    /// The same rule from the distance between the viewport's bottom edge and the content's end (0 = at it; negative while
    /// rubber-banding past it).
    public static func isAtBottom(distanceFromBottom distance: Double, tolerance: Double = AtBottom.tolerance) -> Bool {
        guard distance.isFinite else { return distance < 0 }
        return distance <= max(0, tolerance)
    }
}
