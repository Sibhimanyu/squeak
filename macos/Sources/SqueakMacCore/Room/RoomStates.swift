import Foundation

/// How far the first read of the Room has got.
public enum RoomLoad: Equatable, Sendable { case loading, failed, ready }

/// What the Room draws (DESIGN.md §8.7). The view only draws this; it decides nothing.
public enum RoomViewState: Equatable, Sendable {
    /// The first read is under way: a skeleton of rows.
    case loading
    /// The first read failed: "Couldn't load the Room" and Try again.
    case failed
    /// Read, and nothing here yet.
    case empty
    /// Read, with rows.
    case content
    /// Rows, and an earlier page is on its way: a spinner row at the top.
    case olderLoading
    /// Rows, and the earlier page failed: a quiet line with Try again at the top.
    case olderFailed
}

public enum RoomStates {
    /// `hasContent` is any row or working line to show. The earlier-page flags only count when there are rows.
    public static func decide(load: RoomLoad, hasContent: Bool, olderLoading: Bool, olderFailed: Bool) -> RoomViewState {
        switch load {
        case .loading: return .loading
        case .failed: return .failed
        case .ready:
            guard hasContent else { return .empty }
            if olderLoading { return .olderLoading }
            if olderFailed { return .olderFailed }
            return .content
        }
    }

    /// A failed earlier page is retried by the person only: scrolling near the top must not loop a failing read.
    public static func autoLoadsOlder(hasMoreBefore: Bool, olderFailed: Bool) -> Bool { hasMoreBefore && !olderFailed }
}
