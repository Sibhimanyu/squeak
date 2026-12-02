import Foundation
import Testing

@testable import SqueakMacCore

// Slice 18.3: people are told apart by a stable tint, I read "You", and a picked mention stays in the field as a chip.
@Suite struct RoomPeopleMentionsTests {
    private func thread(_ id: String, name: String, open: Bool = true) -> RoomThread {
        RoomThread(sessionId: id, title: "T-" + id, agent: "claude", state: .idle, name: name, isOpen: open)
    }
    private func lum(_ c: PondTint.RGB) -> Double { PondTint.luminance(c) }

    // MARK: Tint

    @Test func theSamePersonIsTheSameTintAndTheTableIsPinned() {
        for id in ["m-asha", "m-ravi", "name:you", "u_1234"] {
            #expect(PersonTint.hue(forId: id) == PersonTint.hue(forId: id))
            #expect(PersonTint.name(id: id, dark: false) == PersonTint.name(id: id, dark: false))
        }
        // The hue is the People page's avatar hue (`PondAvatars`), so every surface agrees.
        #expect(PersonTint.hue(forId: "m-asha") == PondAvatars.spec(memberId: "m-asha", name: "Asha").hue)
        let hues = ["m-asha", "m-ravi", "m-priya", "m-kiwi", "m-upma"].map { PersonTint.hue(forId: $0) }
        #expect(Set(hues).count == hues.count)
        #expect(PersonTint.hue(forId: "m-asha") == PondTint.hue(for: "m-asha"))
    }

    @Test func noPersonTintLandsInTheDucksBand() {
        for i in 0..<400 { #expect(!PondTint.duckBand.contains(PersonTint.hue(forId: "member-\(i)"))) }
    }

    @Test func tintedNamesAndInitialsKeepTheirContrastInLightAndDark() {
        let light = [PondTint.RGB(hex: Tokens.Light.bg), PondTint.RGB(hex: Tokens.Light.surface), PondTint.RGB(hex: Tokens.Light.surfaceRaised)]
        let dark = [PondTint.RGB(hex: Tokens.Dark.bg), PondTint.RGB(hex: Tokens.Dark.surface), PondTint.RGB(hex: Tokens.Dark.surfaceRaised)]
        let inkLight = PondTint.RGB(hex: Tokens.Light.ink), inkDark = PondTint.RGB(hex: Tokens.Dark.ink)
        for i in 0..<400 {
            let id = "member-\(i)"
            for ground in light { #expect(PondTint.contrast(PersonTint.name(id: id, dark: false), ground) >= PersonTint.minNameContrast, "name light \(id)") }
            for ground in dark { #expect(PondTint.contrast(PersonTint.name(id: id, dark: true), ground) >= PersonTint.minNameContrast, "name dark \(id)") }
            #expect(PondTint.contrast(inkLight, PersonTint.disc(id: id, dark: false)) >= 4.5, "initials light \(id)")
            #expect(PondTint.contrast(inkDark, PersonTint.disc(id: id, dark: true)) >= 4.5, "initials dark \(id)")
        }
    }

    @Test func aPersonIsKeyedByTheirMemberIdElseTheirName() {
        let members = [FlockMember(id: "m-asha", name: "Asha"), FlockMember(id: "m-ravi", name: "Ravi"), FlockMember(id: "m-ravi2", name: "Ravi")]
        #expect(PersonTint.id(forName: "Asha", in: members) == "m-asha")
        #expect(PersonTint.id(forName: "Ravi", in: members) == "name:ravi")
        #expect(PersonTint.id(forName: "Ghost", in: members) == "name:ghost")
    }

    // MARK: You

    @Test func iAmYouWithAYouTagAndAPersonIsTheirNameAndADuckKeepsItsLook() {
        var me = FlockMember(id: "m-me", name: "Sibhi")
        me.you = true
        let members = [me, FlockMember(id: "m-asha", name: "Asha")]
        #expect(RoomPersonLook.of(.me, members: members) == .init(name: "You", tag: "you", tintId: "m-me"))
        #expect(RoomPersonLook.of(.me, members: []) == .init(name: "You", tag: "you", tintId: "name:you"))
        #expect(RoomPersonLook.of(.person("Asha"), members: members) == .init(name: "Asha", tag: nil, tintId: "m-asha"))
        let duck = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Sage 2", agent: nil)
        #expect(RoomPersonLook.of(duck, members: members).tintId == nil && RoomPersonLook.of(duck, members: members).tag == nil)
    }

    // MARK: Mention picker

    @Test func nothingMatchingSaysWhoWasTyped() {
        let threads = [thread("a", name: "Pip")]
        let table: [(String, [String], RoomMention.PickerState)] = [
            ("", ["Asha"], .list), ("pi", [], .list), ("zed", ["Asha"], .empty(typed: "zed")), ("zed", [], .empty(typed: "zed")),
        ]
        for (typed, people, want) in table {
            let draft = "hi @" + typed
            let active = RoomMention.active(in: draft)
            let c = RoomMention.candidates(query: typed, threads: threads, people: people)
            #expect(RoomMention.pickerState(active: active, candidates: c) == want, "\(typed)")
        }
        #expect(RoomMention.pickerState(active: nil, candidates: []) == .hidden)
        #expect(RoomMention.pickerState(active: RoomMention.active(in: "@"), candidates: []) == .hidden)
        #expect(RoomCopy.noOneCalled("zed") == "No one called \u{201C}zed\u{201D}")
    }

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
