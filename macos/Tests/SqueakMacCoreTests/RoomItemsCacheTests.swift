import Foundation
import Testing

@testable import SqueakMacCore

/// The Room's body ran the whole fold (build + fold) on every pass; it now runs once per change of the feed or the names.
@Suite struct RoomItemsCacheTests {
    private func person(_ seq: Int, _ text: String) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, id: "asha", name: "Asha"), kind: .message, level: .room, text: text, attachments: [], at: Int64(seq) * 1000)
    }
    private func feed(_ n: Int) -> RoomFeed {
        var f = RoomFeed()
        _ = f.apply(page: RoomPage(posts: (1...n).map { person($0, "m\($0)") }, latestSeq: n), pageSize: 50)
        return f
    }
    private func stamp(_ revision: Int, owner: String? = "Sibhi", bucket: Int = 0) -> RoomItemsCache.Stamp {
        .init(feedRevision: revision, owner: owner, memberView: false, selfId: nil, canMakeMemberTask: true, mentionNames: [], bucket: bucket)
    }
    private func messageCount(_ items: [RoomItem]) -> Int {
        items.reduce(0) { n, i in if case .group(let g) = i { n + g.messages.count } else { n } }
    }

    @Test func rereadsOfAnUnchangedFeedFoldOnce() {
        let cache = RoomItemsCache()
        let f = feed(20)
        let first = cache.items(stamp(1), feed: f, filesFor: { _ in nil })
        for _ in 0..<30 { #expect(messageCount(cache.items(stamp(1), feed: f, filesFor: { _ in nil })) == messageCount(first)) }
        #expect(cache.recomputes == 1)
        #expect(messageCount(first) == 20)
    }

    @Test func aNewRevisionOrNameOrClockStepFoldsAgainAndShowsTheChange() {
        let cache = RoomItemsCache()
        #expect(messageCount(cache.items(stamp(1), feed: feed(3), filesFor: { _ in nil })) == 3)
        #expect(messageCount(cache.items(stamp(2), feed: feed(4), filesFor: { _ in nil })) == 4)
        #expect(cache.recomputes == 2)
        _ = cache.items(stamp(2, owner: "Other"), feed: feed(4), filesFor: { _ in nil })
        _ = cache.items(stamp(2, owner: "Other", bucket: 1), feed: feed(4), filesFor: { _ in nil })
        #expect(cache.recomputes == 4)
    }

    @Test func invalidateMakesTheNextReadFold() {
        let cache = RoomItemsCache()
        _ = cache.items(stamp(1), feed: feed(2), filesFor: { _ in nil })
        cache.invalidate()
        _ = cache.items(stamp(1), feed: feed(2), filesFor: { _ in nil })
        #expect(cache.recomputes == 2)
    }
}
