import Foundation

// Lane R stand-in for lane Z's `RoomThreadTarget`: which Duck's thread the Room's side panel shows. Dropped for Z's at merge.

public struct RoomThreadTarget: Equatable, Sendable {
    public var pondKey: String
    public var sessionId: String
    /// A Room message the panel's composer quotes (Reply); nil: none.
    public var quotePostId: String?
    public init(pondKey: String, sessionId: String, quotePostId: String? = nil) {
        self.pondKey = pondKey; self.sessionId = sessionId; self.quotePostId = quotePostId
    }
}
