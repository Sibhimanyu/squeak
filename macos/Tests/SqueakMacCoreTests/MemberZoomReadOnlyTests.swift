import Foundation
import Testing

@testable import SqueakMacCore

// A Member's read-only zoom: how a Duck click routes, how the Pond's rows become the zoom's transcript, and what the composer and the
// notices say. Every decision is Core; the view only draws it.

private func card(_ id: String, duckId: String = "duck-1", session: String = "", status: WorkCardStatus = .working, started: Int64 = 1_000, outcome: String? = nil) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "o", name: "Dana"),
        duck: WorkDuck(duckId: duckId, name: "Pip", sessionId: session), status: status, startedAt: started, endedAt: nil, outcome: outcome)
}

private struct Pages: MemberZoomLoading {
    var result: Result<MemberZoomPage, Error>
    func timeline(pond: String, duckId: String, after: Int) async throws -> MemberZoomPage { try result.get() }
}

private func ready(_ composer: ZoomComposerWire?, asOf: Date? = nil) async -> MemberDuckTimeline {
    let page = MemberZoomPage(
        threadId: "t1", events: [ThreadEvent(seq: 1, kind: .agent(text: "On it."))], lastSeq: 1, composer: composer, asOf: asOf,
        ownerOffline: asOf != nil, asOfLine: asOf == nil ? nil : "Dana's Mac is offline. Showing the chat as of 10:42.")
    let t = await MemberDuckTimeline(
        pond: "pond-a", duckId: "duck-1", duckName: "Pip", loader: Pages(result: .success(page)),
        sender: ZoomComposerSend(room: { _, _ in }, direct: { _, _, _ in PondSendResult(state: .queued) }))
    await t.refresh()
    return t
}

@Suite("Member zoom: routing")
struct MemberZoomRoutingTests {
    @Test func aMemberPondWithADuckIdOpensTheReadOnlyZoomOnItsCurrentCard() {
        let cards = [card("old", status: .done, started: 1, outcome: "merged"), card("now", started: 9), card("other", duckId: "duck-2", started: 99)]
        #expect(MemberZoomOpen.resolve(pond: "pond-a", target: "duck-1", cards: cards, name: "Pip") == .zoom(cardId: "now", duckId: "duck-1"))
        // The route Core decides on, for the opener's caller.
        let inputs = DuckOpenInputs(
            sessionId: "", duckName: "Pip", duckPond: "pond-a", pondIsNative: false, chatOnThisMac: false, cards: cards, memberDuckId: "duck-1")
        #expect(DuckOpenRoute.decide(inputs) == .memberReadOnly(duckId: "duck-1"))
    }

    @Test func aDuckWithNoIdOrCardGetsTheOwnerMacWords() {
        let cards = [card("c", duckId: "")]
        let refused = MemberZoomOpen.resolve(pond: "pond-a", target: "", cards: cards, name: "Pip")
        #expect(refused == .refused(.ownerMacOnly(name: "Pip")))
        if case .refused(let why) = refused { #expect(why.words == "Pip's chat is on the Owner's Mac. Open it there.") }
        #expect(MemberZoomOpen.resolve(pond: "pond-a", target: "nobody", cards: cards, name: nil) == .refused(.ownerMacOnly(name: "That duck")))
        // No pond to read through: still the Owner-Mac words, never a zoom.
        #expect(MemberZoomOpen.resolve(pond: nil, target: "duck-1", cards: [card("c")], name: "Pip") == .refused(.ownerMacOnly(name: "Pip")))
    }

    @Test func theOwnersOwnDuckRoutesAsBefore() {
        let own = DuckOpenInputs(
            sessionId: "s1", duckName: "Pip", duckPond: "pond-a", pondIsNative: true, chatOnThisMac: true, cards: [card("c", session: "s1")],
            memberDuckId: nil)
        guard case .zoom(let pond, let target, _, _) = DuckOpenRoute.decide(own) else { Issue.record("not a zoom"); return }
        #expect(pond == "pond-a" && target == .card("c"))
        let away = DuckOpenInputs(sessionId: "s1", duckName: "Pip", duckPond: "pond-a", pondIsNative: true, chatOnThisMac: false)
        #expect(DuckOpenRoute.decide(away) == .cannot(.notOnThisMac(name: "Pip")))
    }
}

@Suite("Member zoom: transcript adapter")
struct MemberTranscriptAdapterTests {
    private let at = Date(timeIntervalSince1970: 1_800_000_000)

    private var rows: [ThreadRow] {
        [
            .user(id: 1, by: "Aarav", text: "Fix the footer", at: at),
            .steps(id: 2, [ActivityStep(kind: "thinking", text: "Looking", at: at), ActivityStep(kind: "tool", text: "Read Footer.swift", at: at),
                           ActivityStep(kind: "tool", text: "Read Header.swift", at: at), ActivityStep(kind: "tool", text: "Edit Footer.swift", at: at)]),
            .agent(id: 5, text: "Done.", at: at),
            .question(id: 6, requestId: "q", text: "Ship it?", options: ["Yes", "No"], resolved: false),
            .changed(id: 7, files: 2, added: 5, removed: 1),
        ]
    }

    @Test func runsStepsAndRepliesLookLikeTheLiveTranscript() throws {
        let adapted = MemberTranscriptAdapter.rows(rows)
        #expect(adapted.turns.map(\.id) == ["m1"])
        let turn = try #require(adapted.turns.first)
        #expect(turn.prompt == "Fix the footer" && turn.author?.name == "Aarav" && ChatFeed.promptStyle(turn) == .bubble)
        let plan = try #require(DuckTranscript.plan(adapted)["m1"])
        // thinking, then the two quiet reads folded and the edit as its own line, then the replies (the first carries the mark).
        guard case .thinking = plan.rows[0], case .steps(_, let items) = plan.rows[1] else { Issue.record("\(plan.rows)"); return }
        guard case .fold(_, let summary, _) = items[0] else { Issue.record("\(items)"); return }
        #expect(summary == "Read 2 files" && items.count == 2)
        #expect(plan.rows[2] == .reply(id: "r5", first: true))
        #expect(plan.rows[3] == .reply(id: "r6", first: false))
        #expect(plan.rows[4] == .reply(id: "r7", first: false))
        let texts = adapted.turns[0].steps.filter(\.isMessage).map(\.label)
        #expect(texts == ["Done.", "Ship it?\n\u{2022} Yes\n\u{2022} No", "Changed 2 files \u{00B7} +5 \u{2212}1"])
    }

    @Test func aMessageStartsANewTurnAndOutputBeforeAnyMessageHasNoPrompt() {
        let adapted = MemberTranscriptAdapter.rows([
            .agent(id: 1, text: "Morning.", at: nil), .user(id: 2, by: nil, text: "hi", at: nil), .agent(id: 3, text: "Hello", at: nil),
        ])
        #expect(adapted.turns.map(\.id) == ["m1", "m2"])
        #expect(adapted.turns[0].auto && ChatFeed.promptStyle(adapted.turns[0]) == .none)
        #expect(adapted.turns[1].author == nil && ChatFeed.promptStyle(adapted.turns[1]) == .bubble)
    }

    @Test func idsStayPutWhenTheThreadGrows() {
        let before = MemberTranscriptAdapter.rows(Array(rows.prefix(3)))
        let after = MemberTranscriptAdapter.rows(rows)
        let ids = { (r: ZoomTranscriptRows) in DuckTranscript.plan(r)["m1"]!.rows.map(\.id) }
        #expect(Array(ids(after).prefix(ids(before).count)) == ids(before))
    }

    @Test func noRowBecomesAControlAndTheSourceIsReadOnly() {
        #expect(MemberTranscriptAdapter.source(rows).isReadOnly)
        #expect(!ZoomTranscriptSource.live(sessionKey: "k").isReadOnly)
        // An approval is only said, resolved or not; there is nothing in the plan to answer it with.
        let said = MemberTranscriptAdapter.rows([
            .user(id: 1, by: nil, text: "go", at: nil), .approval(id: 2, requestId: "a", label: "Run rm", resolved: false),
            .approval(id: 3, requestId: "b", label: "Run ls", resolved: true),
        ])
        #expect(said.turns[0].steps.map(\.label) == ["Waiting for approval: Run rm", "Asked to approve: Run ls"])
    }
}

@Suite("Member zoom: plan")
@MainActor
struct MemberZoomPlanTests {
    @Test func aViewerSeesTheTranscriptWithAShutComposerAndTheRefusal() async {
        let t = await ready(ZoomComposerWire(mode: .roomMention, mention: "@Pip", canPost: false, refusal: "Viewers only watch."))
        let plan = MemberZoomPlan(t)
        #expect(plan.showsTranscript && !plan.showsControls && !plan.composerEnabled && plan.helper == "Viewers only watch.")
    }

    @Test func aMemberPostsToTheRoomWithTheChipOrDirectWhenAllowed() async {
        let room = MemberZoomPlan(await ready(ZoomComposerWire(mode: .roomMention, mention: "@Pip", refusal: "Ducks answer in the Room here.")))
        #expect(room.composerEnabled && room.composerMode == .roomMention(duckName: "Pip", asOf: nil))
        #expect(ZoomComposerPlan(.init(mode: room.composerMode, duckName: "Pip")).chipText == "To Room \u{00B7} @Pip")
        #expect(room.helper == "Ducks answer in the Room here.")

        let direct = MemberZoomPlan(await ready(ZoomComposerWire(mode: .direct, mention: "@Pip")))
        #expect(direct.composerEnabled && direct.composerMode == .direct(duckName: "Pip", asOf: nil) && direct.helper == nil)
        let words = ZoomComposerPlan(.init(mode: direct.composerMode, duckName: "Pip"))
        #expect(words.chipText == "To Pip" && words.chipKind == .direct && words.approvalsNote == nil)
    }

    @Test func anOfflineOwnerShowsTheQuietLineAndTheStaleNote() async {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let plan = MemberZoomPlan(await ready(ZoomComposerWire(mode: .roomMention, mention: "@Pip"), asOf: at))
        #expect(plan.asOfLine == "Dana's Mac is offline. Showing the chat as of 10:42.")
        #expect(plan.composerMode == .roomMention(duckName: "Pip", asOf: at))
        let utc = ZoomComposerPlan(.init(mode: plan.composerMode, duckName: "Pip", timeZone: TimeZone(identifier: "UTC")!))
        #expect(utc.staleNote?.hasPrefix("As of ") == true)
        #expect(MemberZoomPlan(await ready(nil)).asOfLine == nil)
    }

    @Test func aChatThatIsNotSharedSaysTheOwnerMacWordsInsteadOfATranscript() async {
        let t = MemberDuckTimeline(
            pond: "pond-a", duckId: "duck-1", duckName: "Pip", loader: Pages(result: .failure(NativeHostError.http(404, "no"))),
            sender: ZoomComposerSend(room: { _, _ in }, direct: { _, _, _ in PondSendResult(state: .queued) }))
        await t.refresh()
        let plan = MemberZoomPlan(t)
        #expect(!plan.showsTranscript && !plan.composerEnabled)
        #expect(plan.notice == DuckOpenRefusal.ownerMacOnly(name: "Pip").words)
    }

    @Test func loadingHasNoNoticeAndAFailedFirstReadSaysSo() async {
        let loading = MemberDuckTimeline(
            pond: "p", duckId: "d", duckName: "Pip", loader: Pages(result: .failure(NativeHostError.badResponse)),
            sender: ZoomComposerSend(room: { _, _ in }, direct: { _, _, _ in PondSendResult(state: .queued) }))
        #expect(MemberZoomPlan(loading).notice == nil && !MemberZoomPlan(loading).showsTranscript)
        await loading.refresh()
        #expect(MemberZoomPlan(loading).notice == "Pip's chat couldn't be read. It will try again.")
    }
}
