import Foundation

/// The Room's folded rows (`RoomMessages.build` then `RoomFold.fold`), kept until something they read changes. The Room's view
/// body runs for many reasons (a draft, the scroll state, a search, the thread panel); folding the whole feed on each was the
/// cost. The inputs are a stamp: the feed's revision (bumped on every change to it), the names the rows use, and a clock step
/// (day labels move). The files-changed counts come from another store, so the ones the last build read are read again and
/// compared (a cache hit still reads them, which keeps a view observing them). The unread divider is not in here: it is layered
/// over the cached rows by the caller, cheaply, and moves with the person's reading, not with the feed.
public final class RoomItemsCache {
    public struct Stamp: Equatable, Sendable {
        public var feedRevision: Int
        public var owner: String?
        public var memberView: Bool
        public var selfId: String?
        public var canMakeMemberTask: Bool
        public var mentionNames: [String]
        public var bucket: Int
        public init(feedRevision: Int, owner: String?, memberView: Bool, selfId: String?, canMakeMemberTask: Bool, mentionNames: [String], bucket: Int) {
            self.feedRevision = feedRevision
            self.owner = owner
            self.memberView = memberView
            self.selfId = selfId
            self.canMakeMemberTask = canMakeMemberTask
            self.mentionNames = mentionNames
            self.bucket = bucket
        }
    }

    private var stamp: Stamp?
    private var filesRead: [(session: String, count: Int?)] = []
    private var items: [RoomItem] = []
    /// How many times the feed was folded: what tests (and a profile) count.
    public private(set) var recomputes = 0
    public init() {}

    public func invalidate() { stamp = nil }

    public func items(_ now: Stamp, feed: @autoclosure () -> RoomFeed, filesFor: (String) -> Int?, date: Date = Date()) -> [RoomItem] {
        if stamp == now, filesRead.allSatisfy({ filesFor($0.session) == $0.count }) { return items }
        var read: [(session: String, count: Int?)] = []
        let built = RoomMessages.build(
            feed: feed(), now: date, owner: now.owner,
            filesFor: { id in let n = filesFor(id); read.append((id, n)); return n },
            memberView: now.memberView, selfId: now.selfId, canMakeMemberTask: now.canMakeMemberTask, mentionNames: now.mentionNames)
        items = RoomFold.fold(built)
        filesRead = read
        stamp = now
        recomputes += 1
        return items
    }
}
