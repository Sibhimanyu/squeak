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

    @Test func yourOwnMentionOfYourselfIsNotHighlighted() {
        let own = RoomPost(seq: 1, id: "p1", author: RoomAuthor(kind: .person, id: "owner", name: "Sibhi"), kind: .message, level: .room, text: "note to @Sibhi", attachments: [], at: 1000)
        let out = messages(RoomMessages.build(feed: feed([own], threadsOn: true), owner: "Sibhi", mentionNames: ["Sibhi"]))
        #expect(out.map(\.mentionsYou) == [false])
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

    // MARK: Colour

}

// Slice 18.3: people are told apart by a stable tint, I read "You", and a picked mention stays in the field as a chip.
@Suite struct RoomPeopleMentionsTests {
    private func thread(_ id: String, name: String, open: Bool = true) -> RoomThread {
        RoomThread(sessionId: id, title: "T-" + id, agent: "claude", state: .idle, name: name, isOpen: open)
    }
    // MARK: Tint

    // MARK: You

    // MARK: Mention picker

    // MARK: Chips

    @Test func pickingKeepsTheMentionAsAChipAndDeletingTakesItWhole() {
        let names = ["Pip", "Pia Nair"]
        let c = RoomMention.candidates(query: "pi", threads: [thread("a", name: "Pip")], people: ["Pia Nair"])
        let draft = "can you look @pi"
        let pip = RoomMention.choose(c[0], active: RoomMention.active(in: draft), in: draft)
        #expect(pip.draft == "can you look @Pip " && pip.recipient == .thread(sessionId: "a", title: "Pip"))
        #expect(RoomMention.chipRanges(in: pip.draft, names: names) == [13..<17])
        let pia = RoomMention.choose(c[1], active: RoomMention.active(in: "@pi"), in: "@pi")
        #expect(pia.draft == "@Pia Nair " && RoomMention.chipRanges(in: pia.draft, names: names) == [0..<9])
        // Backspace at the chip's end, or inside it, removes all of it; elsewhere it is the field's own.
        #expect(RoomMention.deletingBackward(in: "can you look @Pip", caret: 17, names: names) == .init(draft: "can you look ", caret: 13))
        #expect(RoomMention.deletingBackward(in: "can you look @Pip", caret: 15, names: names)?.draft == "can you look ")
        #expect(RoomMention.deletingBackward(in: "can you look @Pip ", caret: 18, names: names) == nil)
        #expect(RoomMention.deletingBackward(in: "can you look @Pip", caret: 13, names: names) == nil)
        // Not a chip: no space before the @, or a longer word, or an unknown name.
        #expect(RoomMention.chipRanges(in: "mail a@Pip @Pipette @Zed", names: names).isEmpty)
        #expect(RoomMention.chipRanges(in: "@Pip, @Pip!", names: names) == [0..<4, 6..<10])
    }

    @Test func aClosedDucksMentionIsAChipAndNeverSetsARecipient() {
        let closed = thread("b", name: "Pia", open: false)
        let c = RoomMention.candidates(query: "pia", threads: [closed], people: [])
        let r = RoomMention.choose(c[0], active: RoomMention.active(in: "@pia"), in: "@pia")
        #expect(r.draft == "@Pia " && r.recipient == nil)
    }

    @Test func whatIsPostedIsExactlyWhatItWasBeforeChips() {
        // Before: the @token was removed, `to` was set, and the room text was "@<name> <body>".
        let cases: [(typed: String, to: RoomAddressee, label: String)] = [
            ("look at this", .thread(sessionId: "a", title: "Pip"), "Pip"), ("are you free", .person(name: "Pia Nair"), "Pia Nair"),
        ]
        for (typed, to, label) in cases {
            let before = RoomMention.roomText(RoomMention.removing(RoomMention.active(in: typed + " @x")!, from: typed + " @x").trimmingCharacters(in: .whitespacesAndNewlines), to: to)
            // After: the chip is in the field, in front of or after the words.
            for draft in ["@\(label) \(typed)", "\(typed) @\(label) ", "@\(label) \(typed)  "] {
                #expect(RoomMention.roomText(RoomMention.body(draft, to: to), to: to) == before, "\(draft)")
            }
            #expect(before == "@\(label) \(typed)")
        }
        // To everyone, or with no chip for the recipient, the draft goes as typed (a Closed Duck's chip is its own wake-up).
        #expect(RoomMention.body(" @Pia wake up ", to: .everyone) == "@Pia wake up")
        #expect(RoomMention.roomText(RoomMention.body("hello", to: .person(name: "Pia")), to: .person(name: "Pia")) == "@Pia hello")
        #expect(RoomMention.body("a @Pip b", to: .thread(sessionId: "a", title: "Pip")) == "a b")
    }
}
