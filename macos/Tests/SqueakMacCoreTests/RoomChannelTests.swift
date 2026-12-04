import Foundation
import Testing

@testable import SqueakMacCore

// The Room as a channel (docs/mocks/2026-12-04/room-channel): header metrics and words, tabs, the Threads list.
@Suite("Room channel")
struct RoomChannelTests {
    private func post(_ seq: Int, threadOf: String? = nil, deleted: Bool = false, text: String = "hi") -> RoomPost {
        var p = RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, id: "owner", name: "Sam"), text: text, at: Int64(seq) * 1000)
        p.threadOf = threadOf; p.deleted = deleted
        return p
    }

    @Test func theSideInsetIsNarrowerInANarrowPane() {
        let rows: [(Double, Double)] = [(1200, 24), (741, 24), (740, 24), (739, 20), (500, 20)]
        for (w, want) in rows { #expect(RoomChannel.sideInset(paneWidth: w) == want, "\(w)") }
    }

    @Test func headerAndMockMetrics() {
        #expect(RoomChannel.headerHeight == 68 && RoomChannel.tabsHeight == 39 && RoomChannel.composerRadius == 10)
        #expect(RoomChannel.taskRadius == 8 && RoomChannel.taskInset == 12 && RoomChannel.updateRule == 2)
        #expect(RoomRowPlan.cardWidth == 640 && RoomRowPlan.updateWidth == 630)
    }

    @Test func theChannelNameIsThePondsName() {
        #expect(RoomChannel.slug("Abhishri") == "abhishri")
        #expect(RoomChannel.slug("  My  Pond-Two ") == "my-pond-two")
        #expect(RoomChannel.slug("   ") == "room")
        #expect(RoomChannel.placeholder(name: "Abhishri") == "Message #abhishri, or @ a Duck")
        #expect(RoomChannel.emptyTitle(name: "Abhishri") == "This is the start of #abhishri")
    }

    @Test func theMemberLineCountsWhoIsKnown() {
        #expect(RoomChannel.memberLine(count: 0) == nil)
        #expect(RoomChannel.memberLine(count: 1) == "1 member")
        #expect(RoomChannel.memberLine(count: 5) == "5 members")
        #expect(RoomChannel.headerAvatars(names: ["Sibhi", " ", "Asha", "Ravi", "Kit"]) == ["Sibhi", "Asha", "Ravi"])
    }

    @Test func threadsShowOnlyWhereTheHostServesReplies() {
        #expect(RoomChannel.tabs(threadsOn: false, threadCount: 3).map(\.tab) == [.messages])
        let on = RoomChannel.tabs(threadsOn: true, threadCount: 2)
        #expect(on.map(\.label) == ["Messages", "Threads"] && on[1].count == 2 && on[0].count == nil)
        #expect(RoomChannel.tabs(threadsOn: true, threadCount: 0)[1].count == nil)
        #expect(RoomChannel.effective(.threads, threadsOn: false) == .messages)
        #expect(RoomChannel.effective(.threads, threadsOn: true) == .threads)
    }

    @Test func theThreadsListIsNewestReplyFirstAndSkipsDeletedReplies() {
        let posts = [
            post(1), post(2), post(3, threadOf: "p1"), post(4, threadOf: "p2"), post(5, threadOf: "p1"),
            post(6, threadOf: "p2", deleted: true), post(7, threadOf: "gone"),
        ]
        let list = RoomChannel.threads(in: posts)
        #expect(list.map(\.rootId) == ["gone", "p1", "p2"])
        #expect(list.map(\.replies) == [1, 2, 1])
        #expect(list.first { $0.rootId == "p1" }?.lastAt == 5000)
        #expect(RoomChannel.threads(in: [post(1), post(2)]).isEmpty)
    }

    @Test func lastReplyAndTheRepliesLine() {
        let posts = [post(1), post(2, threadOf: "p1"), post(3, threadOf: "p1"), post(4, threadOf: "p1", deleted: true)]
        #expect(RoomChannel.lastReplyAt(to: "p1", in: posts) == 3000)
        #expect(RoomChannel.lastReplyAt(to: "p9", in: posts) == nil)
        let line = RoomChannel.replyLine(count: 2, lastAt: 3000, clock: { "t\($0)" })
        #expect(line.count == "2 replies" && line.last == "Last reply t3000")
        let one = RoomChannel.replyLine(count: 1, lastAt: nil, clock: { _ in "" })
        #expect(one.count == "1 reply" && one.last == nil)
    }

    @Test func anExcerptIsTheFirstLineCut() {
        #expect(RoomChannel.excerpt("\n  Hello there\nsecond") == "Hello there")
        #expect(RoomChannel.excerpt(String(repeating: "a", count: 200), limit: 10) == String(repeating: "a", count: 9) + "\u{2026}")
        #expect(RoomChannel.excerpt("") == "")
    }
}
