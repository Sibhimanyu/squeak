import Foundation
import Testing

@testable import SqueakMacCore

// Slice 19.7: unread from the person's `readUpTo` (a Pond feed seq). Decisions are pure; these are the tables.
@Suite("Room unread and mentions")
struct RoomReadRulesTests {
    private func msg(_ seq: Int?, _ text: String = "t") -> RoomMessage {
        var m = RoomMessage(id: "m\(seq ?? 0)", at: Int64((seq ?? 0) * 1000), author: .person("Asha"), parts: [.text(text, .normal)])
        m.seq = seq
        return m
    }
    private func group(_ author: RoomMessageAuthor, _ seqs: [Int?]) -> RoomItem {
        .group(RoomMessageGroup(author: author, messages: seqs.map { msg($0) }))
    }

    @Test func unreadIsSomeoneElsesMessagePastTheMarker() {
        let rows: [(seq: Int?, mine: Bool, read: Int?, through: Int?, want: Bool)] = [
            (5, false, 4, nil, true), (5, false, 5, nil, false), (5, false, 9, nil, false),
            (5, true, 4, nil, false),          // your own is never unread
            (nil, false, 4, nil, false),       // a line made from a turn or a Task has no seq
            (5, false, nil, nil, false),       // a Pond never read has no unread
            (7, false, 4, 6, false),           // arrived during this visit: read as it came
            (6, false, 4, 6, true),
        ]
        for r in rows { #expect(RoomReadRules.isUnread(msg(r.seq), authorIsMe: r.mine, readUpTo: r.read, through: r.through) == r.want, "\(r)") }
    }

    @Test func theDividerSitsBeforeTheFirstUnreadAndCountsAll() {
        let items = [group(.person("Asha"), [1, 2]), group(.me, [3]), group(.person("Ravi"), [4, 5])]
        let out = RoomReadRules.insertDivider(into: items, readUpTo: 2)
        #expect(out.count == 4)
        guard case .unread(let n) = out[2] else { Issue.record("no divider at 2"); return }
        #expect(n == 2)
        #expect(RoomReadRules.unreadCount(items, readUpTo: 2) == 2)
    }

    @Test func aGroupThatStraddlesTheMarkerIsSplitThere() {
        let out = RoomReadRules.insertDivider(into: [group(.person("Asha"), [1, 2, 3, 4])], readUpTo: 2)
        #expect(out.count == 3)
        guard case .group(let before) = out[0], case .unread(let n) = out[1], case .group(let after) = out[2] else { Issue.record("shape"); return }
        #expect(before.messages.compactMap(\.seq) == [1, 2])
        #expect(after.messages.compactMap(\.seq) == [3, 4])
        #expect(n == 2)
        #expect(before.id != after.id)
    }

    @Test func noDividerWhenCaughtUpOrNeverRead() {
        let items = [group(.person("Asha"), [1, 2])]
        #expect(RoomReadRules.insertDivider(into: items, readUpTo: 2) == items)
        #expect(RoomReadRules.insertDivider(into: items, readUpTo: nil) == items)
        #expect(RoomReadRules.insertDivider(into: [group(.me, [3])], readUpTo: 1).count == 1)
    }

    @Test func whatArrivesDuringTheVisitEarnsNoDivider() {
        let items = [group(.person("Asha"), [1, 2, 3])]
        // The visit began when seq 1 was the newest: 2 and 3 arrived while looking.
        #expect(RoomReadRules.insertDivider(into: items, readUpTo: 1, through: 1) == items)
        #expect(RoomReadRules.unreadCount(items, readUpTo: 0, through: 2) == 2)
    }

    @Test func theMarkerAdvancesOnlyWhenSeenAndNeverBackwards() {
        let rows: [(cur: Int?, newest: Int?, visible: Bool, shown: Bool, bottom: Bool, want: Int?)] = [
            (3, 9, true, true, true, 9),
            (nil, 9, true, true, true, 9),
            (nil, 0, true, true, true, 0),
            (9, 9, true, true, true, nil),      // nothing newer
            (9, 4, true, true, true, nil),      // never decreases
            (3, 9, false, true, true, nil),     // window not visible
            (3, 9, true, false, true, nil),     // the Room is not the shown page
            (3, 9, true, true, false, nil),     // not at the newest end yet
            (3, nil, true, true, true, nil),    // empty feed
        ]
        for r in rows { #expect(RoomReadRules.advance(current: r.cur, newest: r.newest, visible: r.visible, roomShown: r.shown, atBottom: r.bottom) == r.want, "\(r)") }
    }

    @Test func caughtUp() {
        #expect(RoomReadRules.caughtUp(readUpTo: 9, latestSeq: 9))
        #expect(RoomReadRules.caughtUp(readUpTo: 10, latestSeq: 9))
        #expect(!RoomReadRules.caughtUp(readUpTo: 8, latestSeq: 9))
        #expect(RoomReadRules.caughtUp(readUpTo: nil, latestSeq: 9))
    }

    @Test func newestSeqIgnoresLinesWithoutOne() {
        #expect(RoomReadRules.newestSeq([group(.person("A"), [1, nil, 7]), .day(id: "d", label: "Today")]) == 7)
        #expect(RoomReadRules.newestSeq([]) == nil)
    }

    @Test func theSidebarMarkIsAPlainCountAndAnAtWhenMentioned() {
        #expect(RoomReadRules.pondMark(unread: 0, mentions: 0) == nil)
        #expect(RoomReadRules.pondMark(unread: 3, mentions: 0) == .init(text: "3", mention: false, spoken: "3 unread in the Room"))
        let m = RoomReadRules.pondMark(unread: 4, mentions: 1)
        #expect(m?.text == "@4" && m?.mention == true && m?.spoken == "4 unread in the Room, one mentions you")
        #expect(RoomReadRules.pondMark(unread: 5, mentions: 2)?.spoken == "5 unread in the Room, 2 mention you")
        #expect(RoomReadRules.pondMark(unread: 0, mentions: 1)?.text == "@1")
    }

    @Test func aMentionMatchesTheDaemonsRule() {
        let rows: [(String, [String], Bool)] = [
            ("hey @Sibhi look", ["Sibhi"], true), ("@sibhi", ["Sibhi"], true), ("(@Sibhi)", ["Sibhi"], true),
            ("@Sibhi, ok", ["Sibhi"], true), ("@Sibhi Mani is here", ["Sibhi Mani"], true), ("@Sibhi  Mani", ["Sibhi Mani"], true),
            ("@Sibhimanyu", ["Sibhi"], false), ("mail a@Sibhi", ["Sibhi"], false), ("Sibhi", ["Sibhi"], false),
            ("@@Sibhi", ["Sibhi"], false), ("hi @Asha", ["Sibhi"], false), ("@Sibhi", [], false), ("@Sibhi", [""], false),
            ("@a.b+c", ["a.b+c"], true),
        ]
        for (text, names, want) in rows { #expect(RoomMentionYou.mentions(text, names: names) == want, "\(text) \(names)") }
    }

    /// Pins the matcher for tricky names so the compiled-pattern cache cannot change a result (Phase B2).
    @Test func aMentionHoldsForTrickyNamesAndRepeatsFromTheCache() {
        let rows: [(String, [String], Bool)] = [
            ("hi @Zoë!", ["Zoë"], true), ("hi @zoë", ["ZOË"], true), ("@Zoëlle", ["Zoë"], false),
            ("@Ann-Marie said", ["Ann-Marie"], true), ("@Ann said", ["Ann-Marie"], false), ("@Ann-Marie", ["Ann"], true),
            ("@O'Neil ok", ["O'Neil"], true), ("@(x) ok", ["(x)"], true), ("@a|b", ["a|b"], true), ("@a", ["a|b"], false),
            ("@José María", ["José María"], true), ("@José\tMaría", ["José   María"], true),
            ("@Sibhi and @Asha", ["Asha", "Nobody"], true), ("@Sibhi", ["Nobody", "  "], false),
            ("line one\n@Sibhi", ["Sibhi"], true), ("@Sibhi_2", ["Sibhi"], false), ("@Sibhi2", ["Sibhi"], false),
            ("日本 @太郎 です", ["太郎"], true), ("@太郎さん", ["太郎"], false),
        ]
        for _ in 0..<2 { // the second pass answers from the cache
            for (text, names, want) in rows { #expect(RoomMentionYou.mentions(text, names: names) == want, "\(text) \(names)") }
        }
    }

    // MARK: Building the Room

    private func feed(_ posts: [RoomPost], threadsOn: Bool) -> RoomFeed {
        var f = RoomFeed()
        _ = f.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, postThreads: threadsOn), pageSize: 50)
        return f
    }
    private func person(_ seq: Int, _ name: String, _ text: String) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, id: name.lowercased(), name: name), kind: .message, level: .room, text: text, attachments: [], at: Int64(seq) * 1000)
    }
    private func messages(_ items: [RoomItem]) -> [RoomMessage] {
        items.flatMap { item -> [RoomMessage] in if case .group(let g) = item { g.messages } else { [] } }
    }

    @Test func buildCarriesSeqAndMarksMentionsOnlyWithTheFlagOn() {
        let posts = [person(1, "Asha", "hi"), person(2, "Asha", "@Sibhi can you look")]
        let on = messages(RoomMessages.build(feed: feed(posts, threadsOn: true), owner: "Sibhi", mentionNames: ["Sibhi"]))
        #expect(on.map(\.seq) == [1, 2])
        #expect(on.map(\.mentionsYou) == [false, true])
        let off = messages(RoomMessages.build(feed: feed(posts, threadsOn: false), owner: "Sibhi", mentionNames: ["Sibhi"]))
        #expect(off.map(\.mentionsYou) == [false, false])
    }

    @Test func yourOwnMentionOfYourselfIsNotHighlighted() {
        let own = RoomPost(seq: 1, id: "p1", author: RoomAuthor(kind: .person, id: "owner", name: "Sibhi"), kind: .message, level: .room, text: "note to @Sibhi", attachments: [], at: 1000)
        let out = messages(RoomMessages.build(feed: feed([own], threadsOn: true), owner: "Sibhi", mentionNames: ["Sibhi"]))
        #expect(out.map(\.mentionsYou) == [false])
    }

    @Test func voiceOverSaysMentionsYou() {
        let plain = RoomRowPlan.voiceOverLabel(name: "Asha", at: 1000, text: "hi")
        let mention = RoomRowPlan.voiceOverLabel(name: "Asha", at: 1000, text: "hi", mentionsYou: true)
        #expect(!plain.contains("mentions you"))
        #expect(mention.contains("mentions you"))
        #expect(mention.hasSuffix(": hi"))
    }

    // MARK: The mention notice

    private func state(_ mention: RoomReadState.Mention?) -> RoomReadState { RoomReadState(projectId: "pr1", readUpTo: 3, latestSeq: 9, unread: 2, mentions: 1, mention: mention) }
    private let mention = RoomReadState.Mention(seq: 8, id: "p8", author: "Asha", text: "@Sibhi review please")

    @Test func aMentionNotifiesOnceAndIsRecorded() {
        let plan = RoomMentionNotice.plan(state(mention), pondName: "Shop", pondId: "pond1", lookingAtRoom: false, notificationsOn: true)
        #expect(plan.record == 8)
        #expect(plan.note?.title == "Asha mentioned you in Shop")
        #expect(plan.note?.body == "@Sibhi review please")
        #expect(plan.note?.pondId == "pond1" && plan.note?.kind == .roomMention)
        #expect(plan.note?.id == "room-mention-pr1-8")
    }

    @Test func nothingIsPostedWhileYouAreLookingAtTheRoom() {
        let plan = RoomMentionNotice.plan(state(mention), pondName: "Shop", pondId: "pond1", lookingAtRoom: true, notificationsOn: true)
        #expect(plan.note == nil && plan.record == nil)
    }

    @Test func notificationsOffRecordsWithoutABanner() {
        let off = RoomMentionNotice.plan(state(mention), pondName: "Shop", pondId: "pond1", lookingAtRoom: false, notificationsOn: false)
        #expect(off.note == nil && off.record == 8)
        let noPond = RoomMentionNotice.plan(state(mention), pondName: "Shop", pondId: nil, lookingAtRoom: false, notificationsOn: true)
        #expect(noPond.note == nil && noPond.record == 8)
    }

    @Test func noMentionPlansNothing() {
        let plan = RoomMentionNotice.plan(state(nil), pondName: "Shop", pondId: "pond1", lookingAtRoom: false, notificationsOn: true)
        #expect(plan == .init(note: nil, record: nil))
    }

    @Test func aLongMentionIsClippedInTheBanner() {
        let long = RoomReadState.Mention(seq: 8, id: "p8", author: " ", text: String(repeating: "word ", count: 80))
        let note = RoomMentionNotice.plan(state(long), pondName: "Shop", pondId: "pond1", lookingAtRoom: false, notificationsOn: true).note
        #expect(note?.title == "Someone mentioned you in Shop")
        #expect((note?.body.count ?? 999) <= 140)
    }

    @Test func theDaemonsAnswerDecodes() throws {
        let json = #"{"ponds":[{"projectId":"a","readUpTo":4,"notifiedUpTo":null,"latestSeq":9,"unread":3,"mentions":1,"mention":{"seq":8,"id":"p8","author":"Asha","text":"hi"}},{"projectId":"b","readUpTo":null,"notifiedUpTo":null,"latestSeq":0,"unread":0,"mentions":0,"mention":null}]}"#
        struct R: Decodable { var ponds: [RoomReadState] }
        let r = try JSONDecoder().decode(R.self, from: Data(json.utf8))
        #expect(r.ponds[0].readUpTo == 4 && r.ponds[0].mention?.seq == 8)
        #expect(r.ponds[1].readUpTo == nil && r.ponds[1].mention == nil)
    }

    // MARK: Colour

    @Test func theSidebarCountAndTheMentionTintKeepTheirContrast() {
        for dark in [false, true] {
            let t = dark ? (bg: Tokens.Dark.bg, sidebar: Tokens.Dark.sidebar, ink: Tokens.Dark.ink, done: Tokens.Dark.done)
                         : (bg: Tokens.Light.bg, sidebar: Tokens.Light.sidebar, ink: Tokens.Light.ink, done: Tokens.Light.done)
            let done = PondTint.RGB(hex: t.done)
            // The count is text in the unread token on the sidebar and window grounds.
            for g in [t.sidebar, t.bg] { #expect(PondTint.contrast(done, PondTint.RGB(hex: g)) >= 4.5, "count \(dark) on \(String(g, radix: 16))") }
            // A mention row rests on the unread token at 12% over the window; its ink text must still read.
            let b = PondTint.RGB(hex: t.bg)
            let tint = PondTint.RGB(r: b.r * 0.88 + done.r * 0.12, g: b.g * 0.88 + done.g * 0.12, b: b.b * 0.88 + done.b * 0.12)
            #expect(PondTint.contrast(PondTint.RGB(hex: t.ink), tint) >= 4.5, "ink on mention row, dark=\(dark)")
        }
    }
}
