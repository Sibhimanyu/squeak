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

    @Test func theRepliesLineTable() {
        let rows: [(Int, [String], String?)] = [
            (0, [], nil),
            (0, ["Upma"], nil),
            (1, ["Upma"], "1 reply \u{00B7} Upma"),
            (3, ["Upma", "Asha"], "3 replies \u{00B7} Upma, Asha"),
            (3, ["Upma", "Upma", "upma"], "3 replies \u{00B7} Upma"),
            (5, ["Upma", "Asha", "Ravi"], "5 replies \u{00B7} Upma, Asha +1"),
            (9, ["Upma", "Asha", "Ravi", "Pixel", "Kiwi"], "9 replies \u{00B7} Upma, Asha +3"),
            (4, [], "4 replies"),
            (2, ["  ", "Asha"], "2 replies \u{00B7} Asha"),
        ]
        for (count, names, want) in rows { #expect(RoomThreads.summaryLine(count: count, repliers: names) == want, "\(count) \(names)") }
    }

    @Test func theSummaryTakesTheLargerCountAndNamesFromTheRepliesHeld() {
        let held = [post(2, by: "Upma", threadOf: "p1"), post(3, by: "Asha", threadOf: "p1")]
        #expect(RoomThreads.summary(replies: held, name: { $0.author.name }) == "2 replies \u{00B7} Upma, Asha")
        #expect(RoomThreads.summary(replies: held, hostCount: 4, name: { $0.author.name }) == "4 replies \u{00B7} Upma, Asha")
        #expect(RoomThreads.summary(replies: [], hostCount: 3, name: { $0.author.name }) == "3 replies")
        #expect(RoomThreads.summary(replies: [], name: { $0.author.name }) == nil)
    }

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

    @Test func chipsAreMostReactedFirstThenQuickBarOrder() {
        let r: [String: [String]] = ["\u{1F389}": ["a"], "\u{2705}": ["a", "b"], "\u{1F44D}": ["a"], "\u{1F9EA}": ["a", "b"], "\u{1F525}": ["a"]]
        let chips = RoomThreads.chips(r, me: "a", name: { $0 })
        #expect(chips.map(\.emoji) == ["\u{2705}", "\u{1F9EA}", "\u{1F44D}", "\u{1F389}", "\u{1F525}"])
        #expect(chips.map(\.count) == [2, 2, 1, 1, 1])
        #expect(chips.allSatisfy { $0.mine })
        #expect(RoomThreads.chips([:], me: "a", name: { $0 }).isEmpty)
        #expect(RoomThreads.chips(["\u{1F44D}": []], me: "a", name: { $0 }).isEmpty)
    }

    @Test func yourChipIsMineAndSaysWhatAPressDoes() {
        let chips = RoomThreads.chips(["\u{1F44D}": ["asha"], "\u{1F440}": ["owner", "upma"]], me: "owner", name: { $0.capitalized })
        let eyes = chips.first { $0.emoji == "\u{1F440}" }!
        let thumbs = chips.first { $0.emoji == "\u{1F44D}" }!
        #expect(eyes.mine && !thumbs.mine)
        #expect(eyes.hint == "Takes back your reaction" && thumbs.hint == "Adds your reaction")
    }

    @Test func whoReactedReadsYouFirstAndCountsPastThree() {
        let n: (String) -> String = { ["asha": "Asha", "upma": "Upma", "ravi": "Ravi", "kiwi": "Kiwi", "pixel": "Pixel"][$0] ?? "Someone" }
        let rows: [([String], String)] = [
            ([], "No one reacted with \u{1F44D}"),
            (["asha"], "Asha reacted with \u{1F44D}"),
            (["owner"], "You reacted with \u{1F44D}"),
            (["asha", "owner"], "You and Asha reacted with \u{1F44D}"),
            (["asha", "upma", "owner"], "You, Asha and Upma reacted with \u{1F44D}"),
            (["asha", "upma", "ravi", "kiwi"], "Asha, Upma, Ravi and 1 other reacted with \u{1F44D}"),
            (["asha", "upma", "ravi", "kiwi", "pixel", "owner"], "You, Asha, Upma and 3 others reacted with \u{1F44D}"),
        ]
        for (who, want) in rows { #expect(RoomThreads.whoText(emoji: "\u{1F44D}", actors: who, me: "owner", name: n) == want) }
    }

    @Test func anActorIsYouADuckAPersonOrSomeone() {
        let duck = RoomThread(sessionId: "s1", title: "Upma", state: .idle, name: "Upma")
        #expect(RoomThreads.actorName("owner", me: "owner", ducks: [duck], people: [:]) == "You")
        #expect(RoomThreads.actorName("s1", me: "owner", ducks: [duck], people: [:]) == "Upma")
        #expect(RoomThreads.actorName("m-asha", me: "owner", ducks: [duck], people: ["m-asha": "Asha"]) == "Asha")
        #expect(RoomThreads.actorName("zzz", me: "owner", ducks: [], people: [:]) == "Someone")
    }

    @Test func sixQuickReactionsAndMoreInThePicker() {
        #expect(RoomThreads.quick.count == 6)
        #expect(RoomThreads.quick.contains("\u{1F440}") && RoomThreads.quick.contains("\u{2705}"), "the two Ducks use")
        #expect(Set(RoomThreads.quick).isDisjoint(with: RoomThreads.more))
        #expect(Set(RoomThreads.more).count == RoomThreads.more.count)
    }

    // MARK: Panel placement

    @Test func thePanelWidthPlan() {
        // 320 beside the feed once it keeps 600; 330 over the right edge below that (the channel mock).
        let rows: [(Double, RoomThreads.Placement)] = [
            (1400, .beside(width: 320)),
            (920, .beside(width: 320)),
            (919, .over(width: 330)),
            (700, .over(width: 330)),
            (330, .over(width: 330)),
            (300, .over(width: 300)),
            (0, .over(width: 0)),
        ]
        for (w, want) in rows { #expect(RoomThreads.placement(roomWidth: w) == want, "\(w)") }
        #expect(RoomThreads.placement(roomWidth: 1100).width == 320)
    }

    @Test func besideNeverLeavesTheFeedLessThanItsMinimum() {
        for w in stride(from: 0.0, through: 1600.0, by: 7) {
            if case .beside(let p) = RoomThreads.placement(roomWidth: w) {
                #expect(w - p >= RoomThreads.feedMinWidth && p >= RoomThreads.panelMinWidth && p <= RoomThreads.panelWidth)
            }
        }
    }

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

    @Test func nothingShowsWithoutThePageSayingSoOrAPostCarryingIt() {
        #expect(!RoomThreads.enabled(pageSays: false, posts: [post(1), post(2)]))
        #expect(RoomThreads.enabled(pageSays: true, posts: []))
        #expect(RoomThreads.enabled(pageSays: false, posts: [post(1), post(2, threadOf: "p1")]))
        #expect(RoomThreads.enabled(pageSays: false, posts: [post(1, reactions: ["\u{1F44D}": ["a"]])]))
        #expect(!RoomThreads.isReply(post(2, threadOf: "p1"), threadsOn: false))
        #expect(RoomThreads.isReply(post(2, threadOf: "p1"), threadsOn: true))
        #expect(RoomThreads.offer(threadsOn: false, isPost: true, member: false) == .none)
        #expect(RoomThreads.offer(threadsOn: true, isPost: false, member: false) == .none)
        #expect(RoomThreads.offer(threadsOn: true, isPost: true, member: false) == .init(reply: true, react: true))
        #expect(RoomThreads.offer(threadsOn: true, isPost: true, member: true) == .init(reply: true, react: false))
    }

    @Test func theHoverPillIsWhatItWasWhileThreadsAreOff() {
        var m = RoomMessage(id: "m", at: 1, author: .person("Anya"), parts: [.text("hello", .normal)])
        m.canMakeTask = true; m.postId = "p1"
        #expect(RoomRowPlan.actions(for: m, text: "hello", canReply: true) == [.reply, .makeTask, .copy])
        #expect(RoomRowPlan.actions(for: m, text: "hello", canReply: true, threads: .none) == [.reply, .makeTask, .copy])
    }

    @Test func withThreadsOnThePillGainsReactAndReplyOpensTheThreadEvenOnYourOwn() {
        var m = RoomMessage(id: "m", at: 1, author: .person("Anya"), parts: [.text("hello", .normal)])
        m.canMakeTask = true; m.postId = "p1"
        let on = RoomThreads.Offer(reply: true, react: true)
        #expect(RoomRowPlan.actions(for: m, text: "hello", canReply: true, threads: on) == [.reply, .react, .makeTask, .copy])
        var mine = m; mine.author = .me
        #expect(RoomRowPlan.actions(for: mine, text: "hello", canReply: true, threads: on) == [.reply, .react, .makeTask, .copy])
        #expect(RoomRowPlan.actions(for: m, text: "hello", canReply: true, threads: .init(reply: true, react: false)) == [.reply, .makeTask, .copy])
    }

    @Test func voiceOverGetsOneReactionActionPerQuickEmoji() {
        let a = RoomRowPlan.voiceOverActions(actions: [.reply, .react, .copy], openLabel: nil)
        #expect(a.map(\.name) == ["Reply", "Copy"] + RoomThreads.quick.map { "React with \($0)" })
        #expect(RoomRowPlan.voiceOverActions(actions: [.reply, .copy], openLabel: nil).map(\.name) == ["Reply", "Copy"])
    }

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

    @Test func aPageThatSaysThreadsAreOnTurnsThemOnAndAnOldPageDoesNot() {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [post(1)], latestSeq: 1))
        #expect(!f.threadsOn)
        var g = RoomFeed()
        g.apply(page: RoomPage(posts: [post(1)], latestSeq: 1, postThreads: true))
        #expect(g.threadsOn)
        var h = RoomFeed()
        h.apply(page: RoomPage(posts: [post(1), post(2, threadOf: "p1")], latestSeq: 2))
        #expect(h.threadsOn)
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

    @Test func aTaskCardCarriesItsCardPostAndReplyCount() throws {
        let json = #"{"id":"j1","messageId":"p1","text":"fix it","state":"working","createdAt":1,"updatedAt":2,"replyCount":3}"#
        let job = try JSONDecoder().decode(RoomTask.self, from: Data(json.utf8))
        #expect(job.replyCount == 3)
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [post(1)], latestSeq: 1, tasks: [job], postThreads: true))
        let cards = RoomMessages.build(feed: f).compactMap { i -> RoomTaskCard? in if case .system(let s) = i { s.task } else { nil } }
        #expect(cards.first?.messageId == "p1" && cards.first?.replyCount == 3)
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

    @Test func thePanelFeedDrawsTheParentAndRepliesAsRowsInOrder() {
        let t = RoomThreads.thread(root: "p1", held: [post(1), post(2, by: "Asha", threadOf: "p1"), post(3, by: "Upma", threadOf: "p1")], fetched: [])
        let f = RoomThreads.panelFeed(parent: t.parent, replies: t.replies, threads: [])
        let ids = RoomMessages.build(feed: f).compactMap { i -> [RoomMessage]? in if case .group(let g) = i { g.messages } else { nil } }.flatMap { $0 }.map(\.id)
        #expect(ids == ["p1", "p2", "p3"])
    }

    @Test func aReplyIsNamedYouOrItsDuckOrItsAuthor() {
        let duck = RoomThread(sessionId: "s1", title: "Pixel chat", state: .idle, name: "Pixel")
        var d = post(2, by: "Pixel", threadOf: "p1", authorKind: .agent); d.sessionId = "s1"
        #expect(RoomThreads.authorName(post(2, threadOf: "p1"), me: "owner", ducks: [duck]) == "You")
        #expect(RoomThreads.authorName(d, me: "owner", ducks: [duck]) == "Pixel")
        #expect(RoomThreads.authorName(post(2, by: "Asha", threadOf: "p1"), me: "owner", ducks: [duck]) == "Asha")
    }

    @Test func theWordsOfThePanel() {
        #expect(RoomThreads.dividerLabel(count: 1) == "1 reply" && RoomThreads.dividerLabel(count: 4) == "4 replies")
        #expect(RoomThreads.summaryLabel("3 replies \u{00B7} Upma") == "3 replies \u{00B7} Upma. Open the thread")
        #expect(RoomThreads.composerPlaceholder == "Reply in thread" && RoomThreads.closeLabel == "Close thread")
    }
}
