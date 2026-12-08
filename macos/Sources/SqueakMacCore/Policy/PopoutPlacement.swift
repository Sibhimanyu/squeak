import Foundation

/// Where a popout (a toolbar tool's panel, a picker, a menu) goes. Pure: AppKit screen coordinates (Y increases upwards),
/// no windows read here. The popout is anchored to its icon, opens on `edge` (leftward from the right toolbar), is clamped to the
/// window's visible frame, and when the frame is shorter or narrower than the popout it shrinks to fit and its content
/// scrolls inside (`scrolls`).
public enum PopoutPlacement {
    /// The side of the anchor the popout sits on.
    public enum Edge: Equatable, Sendable { case leading, trailing, top, bottom }

    public struct Plan: Equatable, Sendable {
        public let frame: CGRect
        /// The popout was cut to the room there is: its content scrolls inside.
        public let scrolls: Bool
        public let edge: Edge
    }

    public static let gap: CGFloat = 6
    public static let margin: CGFloat = 8

    public static func plan(anchor: CGRect, desired: CGSize, visible: CGRect, edge: Edge = .leading) -> Plan {
        let safe = visible.insetBy(dx: margin, dy: margin)
        let width = min(desired.width, safe.width)
        let height = min(desired.height, safe.height)
        let scrolls = width < desired.width || height < desired.height
        var side = edge
        var x: CGFloat
        var y: CGFloat
        switch edge {
        case .leading, .trailing:
            let left = anchor.minX - gap - width
            let right = anchor.maxX + gap
            let fitsLeft = left >= safe.minX, fitsRight = right + width <= safe.maxX
            if edge == .leading { side = fitsLeft || !fitsRight ? .leading : .trailing } else { side = fitsRight || !fitsLeft ? .trailing : .leading }
            x = side == .leading ? left : right
            // Top-aligned with the icon, then moved up or down until it is inside the frame.
            y = anchor.maxY - height
        case .top, .bottom:
            let above = anchor.maxY + gap
            let below = anchor.minY - gap - height
            let fitsAbove = above + height <= safe.maxY, fitsBelow = below >= safe.minY
            if edge == .top { side = fitsAbove || !fitsBelow ? .top : .bottom } else { side = fitsBelow || !fitsAbove ? .bottom : .top }
            y = side == .top ? above : below
            x = anchor.midX - width / 2
        }
        x = max(safe.minX, min(x, safe.maxX - width))
        y = max(safe.minY, min(y, safe.maxY - height))
        return Plan(frame: CGRect(x: x, y: y, width: width, height: height), scrolls: scrolls, edge: side)
    }
}

/// How big each toolbar popout wants to be before `PopoutPlacement` fits it to the window.
public enum PopoutSize {
    public static func desired(_ tool: RailTool, grown: Bool = false) -> CGSize {
        switch tool {
        case .changes, .files: CGSize(width: 420, height: 560)
        case .streams: CGSize(width: 420, height: 480)
        case .terminal: CGSize(width: 560, height: 360)
        case .artifacts: CGSize(width: 460, height: 520)
        case .tasks: CGSize(width: grown ? 740 : 380, height: 480)
        case .people: CGSize(width: 380, height: 460)
        case .cliq: CGSize(width: 380, height: 460)
        case .notebook: CGSize(width: 440, height: 520)
        }
    }
}

/// The short count or status a popout's header shows beside the tool's name.
public enum PopoutStatus {
    public static func line(_ tool: RailTool, count: Int?) -> String? {
        guard let count else { return nil }
        switch tool {
        case .changes: return count == 0 ? "No changes" : (count == 1 ? "1 file" : "\(count) files")
        case .artifacts: return count == 0 ? nil : (count == 1 ? "1 item" : "\(count) items")
        // Active Streams, Main not counted (`StreamsToolPlan.activeCount`).
        case .streams: return "\u{00B7} \(count) active"
        default: return nil
        }
    }
}
