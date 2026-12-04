import Foundation
import Testing

@testable import SqueakMacCore

@Suite("QuickMessage")
struct QuickMessageTests {
    private func duck(
        _ id: String, _ name: String, pond: String = "p1", open: Bool = true, session: String? = "s", takes: Bool = true,
        activity: PondDuckActivity = .idle, active: Int64 = 0
    ) -> ItemComposerDuck {
        ItemComposerDuck(
            id: id, name: name, pondId: pond, pondName: pond == "p1" ? "StuTalk" : "Other", sessionId: session, isOpen: open,
            activity: activity, chatTakesMessages: takes, lastActiveAt: active)
    }

    private let ponds = [QuickMessagePond(id: "p1", name: "StuTalk"), QuickMessagePond(id: "p2", name: "Other")]

    // MARK: Target across Ponds

    @Test func theNewestDuckAnywhereIsTheDefault() {
        let ducks = [duck("a", "Upma", pond: "p1", active: 1), duck("b", "Poppy", pond: "p2", active: 9)]
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds)?.duck?.id == "b")
    }

    @Test func aPickBeatsTheNotificationsDuckBeatsTheLastTalkedTo() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy", pond: "p2"), duck("c", "Kiwi")]
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, picked: "c", explicit: "b", lastTalkedTo: "a")?.duck?.id == "c")
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, picked: "gone", explicit: "b", lastTalkedTo: "a")?.duck?.id == "b")
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, lastTalkedTo: "a")?.duck?.id == "a")
    }

    @Test func aNamedDuckThatCannotReceiveStaysButTheLastTalkedToIsSkipped() {
        let ducks = [duck("a", "Upma", open: false), duck("b", "Poppy", active: 5)]
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, explicit: "a")?.duck?.id == "a")
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, lastTalkedTo: "a")?.duck?.id == "b")
    }

    @Test func withNoDuckItOffersANewOneInTheFirstPondAndNilWithNoPond() {
        #expect(QuickMessageTargeting.resolve(ducks: [], ponds: ponds) == .newDuck(pondId: "p1", pondName: "StuTalk"))
        #expect(QuickMessageTargeting.resolve(ducks: [], ponds: []) == nil)
    }

    @Test func theTargetLineNamesTheDuckAndMutesThePondWithNoAgentTag() {
        let target = QuickMessageTargeting.resolve(ducks: [duck("a", "Poppy")], ponds: ponds)
        #expect(target?.line(host: .floating) == "To Poppy \u{00B7} StuTalk")
        #expect(target?.lineParts(host: .floating).muted == "StuTalk")
    }

    @Test func choicesAreOpenFirstThenNewestFirstAcrossPonds() {
        let ducks = [duck("old", "A", active: 1), duck("closed", "B", open: false, active: 99), duck("new", "C", pond: "p2", active: 7)]
        #expect(QuickMessageTargeting.choices(ducks: ducks).map(\.id) == ["new", "old", "closed"])
    }

    // MARK: The Room per Pond

    private func can(_ map: [String: PondVerdict]) -> PondCan { PondCan(PondVerdicts(map: map)) }

    @Test func aRoomPickResolvesToThatPondsRoomWhileThePondIsAround() {
        let ducks = [duck("a", "Upma")]
        let target = QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, picked: QuickMessageTargeting.roomPick("p2"))
        #expect(target == .room(pondId: "p2", pondName: "Other"))
        #expect(target?.line(host: .floating) == "To The Room \u{00B7} Other")
        #expect(target?.lineParts(host: .floating).muted == "Other")
        #expect(QuickMessageTargeting.resolve(ducks: ducks, ponds: ponds, picked: QuickMessageTargeting.roomPick("gone"))?.duck?.id == "a")
    }

    @Test func aRoomMessageGoesThroughTheRoomPostPathWithNoDuck() {
        var s = ItemComposerState(host: .floating, target: .room(pondId: "p1", pondName: "StuTalk"))
        s.text = "morning all"
        let send = s.send(opensChat: true)
        #expect(send?.target == nil && send?.pondId == "p1" && send?.route == .room && send?.text == "morning all")
        #expect(send?.sentToId == QuickMessageTargeting.roomPick("p1"))
        // Even where Ducks may be messaged directly, the Room stays a post.
        s.can = can(["message-duck": .allowed, "post-room": .allowed])
        #expect(s.send()?.route == .room)
    }

    @Test func aViewerCannotPostInTheRoomAndGetsTheDaemonsSentence() {
        var s = ItemComposerState(host: .floating, target: .room(pondId: "p1", pondName: "StuTalk"))
        s.text = "hi"
        s.can = can(["post-room": .refused("Viewers can read this Pond only.")])
        #expect(s.disabledReason == "Viewers can read this Pond only.")
        #expect(s.send() == nil && s.route == .none)
        let rows = QuickMessageTargeting.roomChoices(ponds: ponds) { $0 == "p1" ? s.can : PondCan() }
        #expect(rows[0].disabledReason == "Viewers can read this Pond only.")
        #expect(rows[1].disabledReason == nil)
    }

    @Test func theRoomNeedsWordsAndIsSentToLine() {
        var s = ItemComposerState(host: .floating, target: .room(pondId: "p1", pondName: "StuTalk"))
        #expect(s.disabledReason == "Write a message first.")
        s.text = "x"
        #expect(s.canSend)
        let p = ItemComposerProgress.quickSent(duck: nil, sentTo: QuickMessageTargeting.roomPick("p1"), ponds: ponds)
        #expect(p?.text == "Sent to The Room" && p?.hidesAfter == 2)
        #expect(s.target.placeholder(host: .floating) == "Message the Room\u{2026}")
    }

    // MARK: @ switches the target

    @Test func aLoneAtOpensTheListAndIsNotKept() {
        #expect(QuickMessageAt.isTrigger("@"))
        #expect(QuickMessageAt.isTrigger("look at this @"))
        #expect(QuickMessageAt.removingTrigger("look at this @") == "look at this ")
        #expect(QuickMessageAt.removingTrigger("@") == "")
    }

    @Test func anAtInsideAWordIsJustText() {
        #expect(!QuickMessageAt.isTrigger("mail me@"))
        #expect(!QuickMessageAt.isTrigger("hello"))
        #expect(!QuickMessageAt.isTrigger(""))
        #expect(QuickMessageAt.removingTrigger("mail me@") == "mail me@")
    }

    // MARK: Context is offered, never attached

    @Test func offersAreChipsWaitingForAClickAndTheScreenshotButtonIsAlwaysLast() {
        let offers = QuickContextOffers.make(.init(selectedText: "let x = 1", appName: "Xcode", windowTitle: "App.swift", url: nil))
        #expect(offers.map(\.kind) == [.text, .window, .screenshot])
        #expect(offers[0].chip?.kind == .text && offers[1].chip?.label == "Xcode \u{00B7} App.swift")
        #expect(offers[2].chip == nil)
        // Making offers attaches nothing: the state's chips are only what `offer` was given.
        var state = ItemComposerState(host: .floating, target: .newDuck(pondId: "p1", pondName: "StuTalk"))
        #expect(state.chips.isEmpty)
        state.offer(offers[0].chip!)
        #expect(state.chips.count == 1)
    }

    @Test func nothingSelectedAndNoWindowOffersOnlyTheScreenshot() {
        #expect(QuickContextOffers.make(.init(selectedText: "  \n ", appName: "Safari")).map(\.kind) == [.screenshot])
        #expect(QuickContextOffers.make(.init()).map(\.kind) == [.screenshot])
    }

    @Test func squeakItselfOffersNoSelectionOrWindow() {
        let seen = QuickContextOffers.Seen(selectedText: "hi", appName: "Squeak", windowTitle: "Home", isOwnApp: true)
        #expect(QuickContextOffers.make(seen).map(\.kind) == [.screenshot])
    }

    @Test func aPageOffersItsTitleWithTheAddressBeneathAndAddressAloneWhenUntitled() {
        let titled = QuickContextOffers.make(.init(appName: "Safari", windowTitle: "Pricing", url: "https://x.dev/p"))
        #expect(titled[0].chip?.label == "Safari \u{00B7} Pricing" && titled[0].chip?.detail == "https://x.dev/p")
        let bare = QuickContextOffers.make(.init(appName: "Safari", url: "https://x.dev/p"))
        #expect(bare[0].chip?.label == "Safari \u{00B7} https://x.dev/p" && bare[0].chip?.detail == nil)
    }

    @Test func aSelectionIsQuotedWholeUnderAShortLabelAndCapped() {
        let long = String(repeating: "word ", count: 2000)
        let chip = QuickContextOffers.make(.init(selectedText: long)).first?.chip
        #expect(chip?.label.count ?? 999 < 80)
        #expect(chip?.detail?.hasSuffix("\u{2026}") == true)
        #expect((chip?.detail?.count ?? 0) <= QuickContextOffers.maxSelection + 1)
        let body = ItemComposerMessage.body("explain", context: [ItemContextChip(kind: .text, label: "Selected text", detail: "a\nb")])
        #expect(body == "Looking at: Selected text\n> a\n> b\n\nexplain")
    }

    @Test func remainingDropsWhatIsAlreadyAttached() {
        let offers = QuickContextOffers.make(.init(selectedText: "hi", appName: "Safari", windowTitle: "T"))
        let left = QuickContextOffers.remaining(offers, attached: [offers[0].chip!])
        #expect(left.map(\.kind) == [.window, .screenshot])
    }

    // MARK: Send feedback and finish

    @Test func theSentLineNamesTheDuckAndSaysWorkingAndFadesAfterTwoSeconds() {
        let working = duck("a", "Poppy", activity: .working)
        let p = ItemComposerProgress.quickSent(duck: working, sentTo: "a")
        #expect(p?.text == "Sent to Poppy \u{00B7} working\u{2026}" && p?.hidesAfter == 2 && p?.offersOpenChat == false)
        #expect(ItemComposerProgress.quickSent(duck: duck("a", "Poppy"), sentTo: "a")?.text == "Sent to Poppy")
        #expect(ItemComposerProgress.quickSent(duck: working, sentTo: "other") == nil)
        #expect(ItemComposerProgress.quickSent(duck: nil, sentTo: "a") == nil)
    }

    @Test func commandReturnAsksToOpenTheChat() {
        var s = ItemComposerState(host: .floating, target: .duck(duck("a", "Poppy")))
        s.text = "hi"
        #expect(s.send(opensChat: true)?.opensChat == true)
        #expect(s.send()?.opensChat == false)
    }

    @Test func theRingMovesOnlyWhileDictatingAndNeverUnderReduceMotion() {
        #expect(QuickMessageRing.moves(dictating: true, reduceMotion: false))
        #expect(!QuickMessageRing.moves(dictating: false, reduceMotion: false))
        #expect(!QuickMessageRing.moves(dictating: true, reduceMotion: true))
    }

    @Test func hintsAndPlaceholderAreOneLineEachAndOnlyTheFloatingHostHasHints() {
        #expect(ItemComposerHost.floating.hint == "\u{21A9} send \u{00B7} \u{2318}\u{21A9} send and open chat \u{00B7} esc close")
        #expect(ItemComposerHost.docked.hint == nil)
        let target = ItemComposerTarget.duck(duck("a", "Poppy"))
        #expect(target.placeholder(host: .floating) == "Message Poppy\u{2026}")
        #expect(target.placeholder(host: .docked) == "Ask Poppy about this\u{2026}")
    }
}
