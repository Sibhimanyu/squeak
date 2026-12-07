import Foundation
import Testing

@testable import SqueakMacCore

// Slice 19.7: the @mention matcher and the once-only notice. Unread, the divider and the Pond mark are the daemon's Attention now
// (WorkStateCoreTests).
@Suite("Room unread and mentions")
struct RoomReadRulesTests {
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
