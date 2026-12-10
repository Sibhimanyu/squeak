import Foundation
import Testing

@testable import SqueakMacCore

// Slice 19.5: replies and reactions. The pure decisions the views draw from, as tables.
@Suite("Room threads and reactions")
struct RoomThreadsTests {
    private func post(_ seq: Int, by: String = "Sam", id: String? = nil, threadOf: String? = nil, reactions: [String: [String]] = [:], kind: RoomPostKind = .message, authorKind: RoomAuthorKind = .person) -> RoomPost {
        var p = RoomPost(seq: seq, id: id ?? "p\(seq)", author: RoomAuthor(kind: authorKind, id: by == "Sam" ? "owner" : by.lowercased(), name: by), kind: kind, text: "t\(seq)", at: Int64(seq) * 1000)
        p.threadOf = threadOf; p.reactions = reactions
        return p
    }

    // MARK: The replies line

    @Test func aDeletedReplyDoesNotCountAndRepliesComeOldestFirst() {
        var gone = post(4, threadOf: "p1"); gone.deleted = true
        let r = RoomThreads.replies(to: "p1", in: [post(5, threadOf: "p1"), gone, post(2, threadOf: "p1"), post(3, threadOf: "other"), post(1, id: "p1")])
        #expect(r.map(\.seq) == [2, 5])
    }

    // MARK: Reactions

    @Test func theToggleRule() {
        let none: [String: [String]] = [:]
        let on = RoomThreads.toggled(none, emoji: "\u{1F44D}", by: "owner")
        #expect(on.on && on.reactions == ["\u{1F44D}": ["owner"]])
        let two = RoomThreads.toggled(on.reactions, emoji: "\u{1F44D}", by: "asha")
        #expect(two.on && two.reactions["\u{1F44D}"] == ["owner", "asha"])
        let off = RoomThreads.toggled(two.reactions, emoji: "\u{1F44D}", by: "owner")
        #expect(!off.on && off.reactions == ["\u{1F44D}": ["asha"]])
        let gone = RoomThreads.toggled(off.reactions, emoji: "\u{1F44D}", by: "asha")
        #expect(!gone.on && gone.reactions.isEmpty, "an emoji nobody holds is gone")
        let other = RoomThreads.toggled(on.reactions, emoji: "\u{1F389}", by: "owner")
        #expect(other.on && other.reactions.count == 2, "another emoji is its own toggle")
    }

    // MARK: Panel placement

    @Test func oneThreadAtATime() {
        #expect(RoomThreads.opening("p2", current: "p1") == "p2")
        #expect(RoomThreads.opening("p1", current: nil) == "p1")
        #expect(RoomThreads.closing(current: "p1") == nil)
    }

    // MARK: Where a reply goes

    @Test func replyRoutes() {
        #expect(RoomThreads.replyRoute(rootIsCard: true, member: false) == .comment)
        #expect(RoomThreads.replyRoute(rootIsCard: true, member: true) == .comment)
        #expect(RoomThreads.replyRoute(rootIsCard: false, member: false) == .threadReply)
        #expect(RoomThreads.replyRoute(rootIsCard: false, member: true) == .none)
    }

    // MARK: The gate: nothing changes while the host's flag is off

    // MARK: Decoding and the feed

    @Test func decodesThreadOfReactionsAndDeletedWhenSentAndIgnoresThemWhenNot() throws {
        let json = """
        {"posts":[{"seq":1,"id":"a","author":{"kind":"person","name":"Sam"},"text":"hi","at":5,"threadOf":"r","reactions":{"\u{1F44D}":["owner","asha"],"\u{1F389}":[]},"deletedAt":9},
                  {"seq":2,"id":"b","author":{"kind":"person","name":"Sam"},"text":"old host","at":6}],"latestSeq":2,"threads":[],"postThreads":true}
        """
        let page = try JSONDecoder().decode(RoomPage.self, from: Data(json.utf8))
        #expect(page.postThreads)
        #expect(page.posts[0].threadOf == "r" && page.posts[0].reactions == ["\u{1F44D}": ["owner", "asha"]] && page.posts[0].deleted)
        #expect(page.posts[1].threadOf == nil && page.posts[1].reactions.isEmpty && !page.posts[1].deleted)
        let old = try JSONDecoder().decode(RoomPage.self, from: Data(#"{"posts":[],"latestSeq":0,"threads":[]}"#.utf8))
        #expect(!old.postThreads)
    }

    @Test func aReactionOnAPostAlreadyHeldReplacesTheRowInPlace() {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [post(1), post(2), post(3)], latestSeq: 3, postThreads: true))
        let ids = f.rows.map(\.id)
        var again = post(2); again.reactions = ["\u{1F44D}": ["owner"]]
        #expect(f.receive(again) == .none)
        #expect(f.rows.map(\.id) == ids, "no row moves, appears or goes")
        #expect(f.rows[1].post.reactions == ["\u{1F44D}": ["owner"]])
        var taken = again; taken.reactions = [:]
        _ = f.receive(taken)
        #expect(f.rows[1].post.reactions.isEmpty)
    }

    @Test func aReplyLeavesTheMainFeedAndItsParentKeepsTheReactions() {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [post(1, reactions: ["\u{1F44D}": ["owner"]]), post(2, by: "Asha", threadOf: "p1"), post(3, by: "Asha")], latestSeq: 3, postThreads: true))
        let items = RoomMessages.build(feed: f)
        let messages = items.compactMap { i -> [RoomMessage]? in if case .group(let g) = i { g.messages } else { nil } }.flatMap { $0 }
        #expect(messages.map(\.id) == ["p1", "p3"])
        #expect(messages[0].reactions == ["\u{1F44D}": ["owner"]] && messages[0].postRef == "p1")
    }

    @Test func withThreadsOffAReplyShapedPostIsNotHiddenBecauseNoneIsServed() {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [post(1), post(3, by: "Asha")], latestSeq: 3))
        let messages = RoomMessages.build(feed: f).compactMap { i -> [RoomMessage]? in if case .group(let g) = i { g.messages } else { nil } }.flatMap { $0 }
        #expect(messages.map(\.id) == ["p1", "p3"])
        #expect(messages.allSatisfy { $0.reactions.isEmpty })
    }

    // MARK: The panel's rows

    @Test func theThreadIsTheFirstPostAndItsRepliesOnceEachOldestFirst() {
        let parent = post(1)
        let held = [post(1), post(4, by: "Upma", threadOf: "p1"), post(3, by: "Asha", threadOf: "p1")]
        let fetched = [post(1), post(2, by: "Pixel", threadOf: "p1", authorKind: .agent), post(3, by: "Asha", threadOf: "p1")]
        let t = RoomThreads.thread(root: "p1", held: held, fetched: fetched)
        #expect(t.parent?.id == parent.id)
        #expect(t.replies.map(\.seq) == [2, 3, 4])
        #expect(RoomThreads.thread(root: "gone", held: held, fetched: fetched).parent == nil)
    }

    @Test func theHeldCopyOfAReplyWinsOverTheFetchedOne() {
        var newer = post(2, threadOf: "p1"); newer.reactions = ["\u{1F44D}": ["owner"]]
        let t = RoomThreads.thread(root: "p1", held: [newer], fetched: [post(2, threadOf: "p1")])
        #expect(t.replies.first?.reactions == ["\u{1F44D}": ["owner"]])
    }

}
