import CoreGraphics
import Foundation

/// When the floating duck is on screen. Pure, so the AppKit glue only reads the answer.
public enum DuckVisibility {
    /// - userHidden: the owner turned the duck off (menu item or ⌃⌥H).
    /// - fullScreenFront: the frontmost app is showing a full-screen window.
    /// - needsYou: the daemon says something is waiting on the owner (`/state` attention count).
    /// A hidden duck stays hidden everywhere; a full-screen app hides it unless something needs you.
    public static func isVisible(fullScreenFront: Bool, needsYou: Bool, userHidden: Bool) -> Bool {
        if userHidden { return false }
        return !fullScreenFront || needsYou
    }

    /// One on-screen window as the window server reports it (owner pid, layer, bounds in screen points).
    public struct WindowInfo: Equatable, Sendable {
        public var ownerPID: Int32
        public var layer: Int
        public var bounds: CGRect
        public init(ownerPID: Int32, layer: Int, bounds: CGRect) {
            self.ownerPID = ownerPID
            self.layer = layer
            self.bounds = bounds
        }
    }

    /// True when the frontmost app has a normal-layer window covering a whole display. A full-screen window
    /// covers the display including the menu bar strip, which a maximised (zoomed) window never does.
    /// Window bounds and screen frames must share one coordinate space (top-left origin or both bottom-left).
    public static func isFullScreen(
        frontmostPID: Int32?, windows: [WindowInfo], screens: [CGRect], tolerance: CGFloat = 1
    ) -> Bool {
        guard let frontmostPID else { return false }
        return windows.contains { window in
            window.ownerPID == frontmostPID && window.layer == 0
                && screens.contains { covers(window.bounds, $0, tolerance: tolerance) }
        }
    }

    private static func covers(_ window: CGRect, _ screen: CGRect, tolerance: CGFloat) -> Bool {
        window.minX <= screen.minX + tolerance && window.minY <= screen.minY + tolerance
            && window.maxX >= screen.maxX - tolerance && window.maxY >= screen.maxY - tolerance
    }
}
