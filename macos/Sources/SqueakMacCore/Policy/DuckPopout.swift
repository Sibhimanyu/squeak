import CoreGraphics
import Foundation

// The floating duck's popout (spec 27, slices 27.4 and 27.11) as pure values: where the popout opens beside the duck, what a
// dropped file becomes, and when a reply shows in the duck's bubble. The AppKit glue only feeds events in and draws the answer.

/// Where the popout (or the reply bubble) sits beside the duck: on the side with room, centred on the duck along that
/// side, clamped inside the screen's usable area. Frames are AppKit screen coordinates (origin bottom-left).
public enum DuckPopoutPlacement {
    /// Space between the duck and the popout's edge; the arrow lives in it.
    public static let gap: CGFloat = 10
    /// How far the arrow reaches out of the popout toward the duck (less than `gap`, so it never touches the duck).
    public static let arrowLength: CGFloat = 8
    /// Smallest distance to the screen's usable edges.
    public static let edgeMargin: CGFloat = 8
    /// The arrow stays this far from a corner (the panel's 24 pt corner radius plus the arrow's half width).
    public static let arrowInset: CGFloat = 32

    /// The popout's edge that carries the arrow, the one facing the duck.
    public enum Edge: Sendable, Equatable { case left, right, top, bottom }

    public struct Result: Sendable, Equatable {
        /// The popout's body (the glass), without the arrow.
        public var frame: CGRect
        public var arrowEdge: Edge
        /// Where the arrow's tip meets its edge: points from the edge's top (left and right edges) or from its left
        /// (top and bottom edges), already kept off the corners.
        public var arrowOffset: CGFloat

        /// The window: the body plus the arrow's reach on the arrow's side, so the arrow is drawn inside it.
        public var windowFrame: CGRect {
            let r = DuckPopoutPlacement.arrowLength
            switch arrowEdge {
            case .left: return CGRect(x: frame.minX - r, y: frame.minY, width: frame.width + r, height: frame.height)
            case .right: return CGRect(x: frame.minX, y: frame.minY, width: frame.width + r, height: frame.height)
            case .top: return CGRect(x: frame.minX, y: frame.minY, width: frame.width, height: frame.height + r)
            case .bottom: return CGRect(x: frame.minX, y: frame.minY - r, width: frame.width, height: frame.height + r)
            }
        }
    }

    /// `duck` is the floating duck's window frame, `size` the popout's wanted size, `visible` the screen's `visibleFrame`.
    /// Beside the duck first (the side with more room; a duck at the right edge opens to its left); above or below it when
    /// neither side fits the width. A popout taller or wider than the screen shrinks to fit.
    public static func place(duck: CGRect, size: CGSize, visible: CGRect) -> Result {
        let m = edgeMargin
        let w = min(size.width, max(0, visible.width - 2 * m))
        var h = min(size.height, max(0, visible.height - 2 * m))
        let roomRight = visible.maxX - m - duck.maxX - gap
        let roomLeft = duck.minX - gap - visible.minX - m

        func beside(popoutOnRight: Bool) -> Result {
            let x = popoutOnRight ? duck.maxX + gap : duck.minX - gap - w
            var y = duck.midY - h / 2
            y = max(visible.minY + m, min(y, visible.maxY - m - h))
            let frame = CGRect(x: x, y: y, width: w, height: h)
            // The popout is on the duck's right: the arrow sits on its left edge.
            return Result(frame: frame, arrowEdge: popoutOnRight ? .left : .right,
                          arrowOffset: clampedArrow(frame.maxY - duck.midY, extent: h))
        }

        let fitsRight = roomRight >= w, fitsLeft = roomLeft >= w
        if fitsRight || fitsLeft {
            let onRight = fitsRight && fitsLeft ? roomRight > roomLeft : fitsRight
            return beside(popoutOnRight: onRight)
        }

        // Neither side has the width: above or below, whichever has more height, shrinking to what is left.
        let roomAbove = visible.maxY - m - duck.maxY - gap
        let roomBelow = duck.minY - gap - visible.minY - m
        let above = roomAbove >= roomBelow
        h = min(h, max(0, above ? roomAbove : roomBelow))
        var x = duck.midX - w / 2
        x = max(visible.minX + m, min(x, visible.maxX - m - w))
        let frame = CGRect(x: x, y: above ? duck.maxY + gap : duck.minY - gap - h, width: w, height: h)
        return Result(frame: frame, arrowEdge: above ? .bottom : .top,
                      arrowOffset: clampedArrow(duck.midX - frame.minX, extent: w))
    }

    private static func clampedArrow(_ offset: CGFloat, extent: CGFloat) -> CGFloat {
        guard extent > 2 * arrowInset else { return extent / 2 }
        return max(arrowInset, min(offset, extent - arrowInset))
    }
}

/// What the owner dropped on the duck, waiting in the popout's composer slot. The composer sends it with the message; this
/// only decides what is accepted and keeps the list.
public struct DuckDropAttachments: Sendable, Equatable {
    public struct Item: Sendable, Equatable, Identifiable {
        public enum Kind: Sendable, Equatable { case image, file }
        public var url: URL
        public var kind: Kind
        public var id: String { url.standardizedFileURL.path }
        /// The chip's text: the file's own name.
        public var name: String { url.lastPathComponent }
    }

    /// One thing a drag carried: its file URL and whether it is a folder (folders are not attached).
    public struct Dropped: Sendable, Equatable {
        public var url: URL
        public var isDirectory: Bool
        public init(url: URL, isDirectory: Bool = false) {
            self.url = url
            self.isDirectory = isDirectory
        }
    }

    /// Most files a chat takes from one drop sequence.
    public static let limit = 10
    static let imageExtensions: Set<String> = ["png", "jpg", "jpeg", "gif", "heic", "heif", "webp", "tiff", "tif", "bmp"]

    public private(set) var items: [Item] = []
    public init() {}

    public var isEmpty: Bool { items.isEmpty }

    /// Whether a drag with these items would attach anything (the dashed ring shows only then).
    public static func accepts(_ drops: [Dropped]) -> Bool {
        drops.contains { $0.url.isFileURL && !$0.isDirectory }
    }

    public static func kind(of url: URL) -> Item.Kind {
        imageExtensions.contains(url.pathExtension.lowercased()) ? .image : .file
    }

    /// Attaches what a drop carried. Folders, non-file URLs and a file already attached are skipped, and the list stops at
    /// `limit`. Returns how many were added.
    @discardableResult
    public mutating func add(_ drops: [Dropped]) -> Int {
        var added = 0
        for drop in drops where drop.url.isFileURL && !drop.isDirectory {
            guard items.count < Self.limit else { break }
            let item = Item(url: drop.url, kind: Self.kind(of: drop.url))
            guard !items.contains(where: { $0.id == item.id }) else { continue }
            items.append(item)
            added += 1
        }
        return added
    }

    public mutating func remove(id: Item.ID) { items.removeAll { $0.id == id } }
    public mutating func clear() { items.removeAll() }
}

/// A Quick message the owner just sent, to the chat whose daemon key is `key`.
public struct QuickSend: Sendable, Equatable {
    public var key: String
    public var at: Date
    public init(key: String, at: Date) {
        self.key = key
        self.at = at
    }
}

/// The reply bubble beside the duck: which reply earns it, and its life (shown 6 s, hover holds it, then a fade). The
/// daemon chooses the reply's words (`DeskGlanceState.Reply.text`); this only decides whether it belongs to a Quick message.
public struct DuckReplyBubble: Sendable, Equatable {
    /// A reply counts when it lands within this long after the Quick message ("within a few seconds").
    public static let window: TimeInterval = 10
    /// A reply stamped slightly before the send (clock rounding) still counts.
    static let skew: TimeInterval = 2
    /// Shown this long, then it fades (the mock: 6 s).
    public static let shownFor: TimeInterval = 6
    /// After the pointer leaves a held bubble it stays this long.
    public static let afterHover: TimeInterval = 2
    public static let fadeDuration = MotionToken.standard.duration

    public enum Phase: Sendable, Equatable {
        case hidden
        case shown
        /// 0 (just started) ... 1 (gone).
        case fading(Double)
    }

    public private(set) var reply: DeskGlanceState.Reply?
    private var expiresAt: Date?
    private var held = false
    private var seen: Set<String> = []

    public init() {}

    /// The reply that answers `send`: the newest one from that chat inside the window.
    public static func match(_ send: QuickSend?, in replies: [DeskGlanceState.Reply]) -> DeskGlanceState.Reply? {
        guard let send else { return nil }
        return replies
            .filter { sameChat($0.key, send.key) && $0.at >= send.at.addingTimeInterval(-skew) && $0.at <= send.at.addingTimeInterval(window) }
            .max { $0.at < $1.at }
    }

    /// A reply's key is the app's session key (`squeak-native:…`); a Quick send knows the host's chat id. Same chat when either
    /// form matches.
    static func sameChat(_ replyKey: String, _ sent: String) -> Bool {
        if replyKey == sent { return true }
        guard let key = SessionKey(stringValue: replyKey) else { return false }
        return PondOpenResolver.hostId(of: key) == sent || key.hostSessionId == sent
    }

    private static func identity(_ r: DeskGlanceState.Reply) -> String { "\(r.key)|\(r.at.timeIntervalSince1970)" }

    /// Offers the latest glance. Shows the matching reply once; a reply already shown or dismissed never returns.
    /// Returns true when a bubble starts.
    @discardableResult
    public mutating func offer(send: QuickSend?, replies: [DeskGlanceState.Reply], now: Date) -> Bool {
        guard let match = Self.match(send, in: replies), !seen.contains(Self.identity(match)) else { return false }
        seen.insert(Self.identity(match))
        reply = match
        held = false
        expiresAt = now.addingTimeInterval(Self.shownFor)
        return true
    }

    /// The pointer is over the bubble (holds it) or left it (it stays a little longer).
    public mutating func hover(_ over: Bool, now: Date) {
        guard reply != nil, phase(now: now) != .hidden else { return }
        held = over
        if !over { expiresAt = max(expiresAt ?? now, now.addingTimeInterval(Self.afterHover)) }
    }

    /// The owner acted on it (Open chat, opened the popout): gone at once.
    public mutating func dismiss() {
        reply = nil
        expiresAt = nil
        held = false
    }

    public func phase(now: Date) -> Phase {
        guard reply != nil, let expiresAt else { return .hidden }
        if held || now < expiresAt { return .shown }
        let progress = now.timeIntervalSince(expiresAt) / Self.fadeDuration
        return progress >= 1 ? .hidden : .fading(progress)
    }

    /// When the bubble is gone for good (nil: nothing pending, or held by the pointer). The view can sleep until then.
    public func endsAt(now: Date) -> Date? {
        guard reply != nil, let expiresAt, !held, phase(now: now) != .hidden else { return nil }
        return expiresAt.addingTimeInterval(Self.fadeDuration)
    }
}
