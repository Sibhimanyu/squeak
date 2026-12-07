import Foundation
import Testing

@testable import SqueakMacCore

// The Room cards of the approved mock (ushuaia/.context/mocks/room-cards): what a card draws for each state, decided in Core from the
// daemon's card fields (and the Task view, when the store has one). The fixture is the mock's own content.

private struct MockCards: Decodable {
    var now: Int64
    var cards: [Failable<WorkCard>]
}

private func mock() throws -> (now: Date, cards: [String: WorkCard]) {
    let url = try #require(Bundle.module.url(forResource: "mock-cards", withExtension: "json", subdirectory: "room-cards"))
    let m = try JSONDecoder().decode(MockCards.self, from: Data(contentsOf: url))
    let cards = m.cards.compactMap(\.value)
    return (Date(timeIntervalSince1970: Double(m.now) / 1000), Dictionary(uniqueKeysWithValues: cards.map { ($0.id, $0) }))
}

private func face(_ id: String) throws -> WorkCardPresentation {
    let m = try mock()
    return WorkCardPresentation(try #require(m.cards[id]), now: m.now)
}

@MainActor private func question(_ p: WorkCardPresentation) -> WorkCardPresentation.Question? {
    for case .question(let q) in p.sections { return q }
    return nil
}

@Suite("Room cards: the face of each state")
struct RoomCardFaceTests {
    @Test func theFixtureDecodesAllNineCards() throws {
        let m = try mock()
        #expect(m.cards.count == 10)
        #expect(m.cards["t-audit"]?.status == .working && m.cards["t-ask"]?.status == .asking && m.cards["t-done-1"]?.status == .done)
    }

    // MARK: Working (still 01)

    @Test func workingCardNewDuckWithDucklings() throws {
        let p = try face("t-audit")
        #expect(p.routingLine == "Sibhimanyu asked Hazel \u{00B7} New Duck")
        #expect(p.now == WorkCardPresentation.NowLine(verb: "reading", code: "lib/fees.ts"))
        #expect(p.mark == .working && !p.edge && p.statusWord == "Working")
        let d = try #require(p.ducklings)
        #expect(d.countText == "4 ducklings" && d.doneText == "2 of 4 done" && !d.paused)
        #expect(d.items.map(\.name) == ["auth", "fees", "messaging", "tests"])
        #expect(d.items.map(\.done) == [true, true, false, false])
        // The elapsed clock counts from the card's start: the still's 4:13.
        let m = try mock()
        #expect(WorkCardPresentation.elapsed(try #require(m.cards["t-audit"]), now: m.now) == "4:13")
    }

    @Test func pickedUpCardSaysWhenItLastWorked() throws {
        let p = try face("t-relay")
        #expect(p.routingLine == "Sibhimanyu asked Bean \u{00B7} picked up \u{00B7} last worked 3d ago")
        #expect(p.now == WorkCardPresentation.NowLine(verb: "running", code: "swift test --filter RelayTests"))
        #expect(p.ducklings == nil)
    }

    @Test func agoWords() {
        let now = Date(timeIntervalSince1970: 10_000)
        #expect(WorkCardPresentation.lastWorked(ms: 10_000_000 - 30_000, now: now) == "just now")
        #expect(WorkCardPresentation.lastWorked(ms: 10_000_000 - 5 * 60_000, now: now) == "5m ago")
        #expect(WorkCardPresentation.lastWorked(ms: 10_000_000 - 3 * 3_600_000, now: now) == "3h ago")
        #expect(WorkCardPresentation.lastWorked(ms: 10_000_000 - 3 * 86_400_000, now: now) == "3d ago")
    }

    @Test func aTaskWithoutRoutingOrDucklingsDrawsOnlyWhatIsKnown() {
        let c = WorkCard(
            id: "t", postId: "p", title: "x", askedBy: WorkPerson(kind: .person, id: "o", name: ""), duck: WorkDuck(duckId: "d", name: "Pip", sessionId: "s"),
            status: .working, stepCount: 0)
        let p = WorkCardPresentation(c)
        #expect(p.routingLine.isEmpty && p.now == nil && p.ducklings == nil)
        // The free-text step of an older daemon is the "now" verb alone.
        var older = c; older.currentStep = "Running swift test"
        #expect(WorkCardPresentation(older).now == WorkCardPresentation.NowLine(verb: "Running swift test", code: nil))
    }

    // MARK: Needs you (stills 02 and 03)

    @Test @MainActor func questionCardHasOneRecommendedOptionAndAmberEdge() throws {
        let p = try face("t-ask")
        #expect(p.edge && p.mark == .asking)
        let q = try #require(question(p))
        #expect(q.needLine == "Hazel asks" && q.text == "Where should I start?")
        #expect(q.options.map(\.title) == ["Money first: fees and refunds", "Access and roles", "Messaging", "Everything in parallel"])
        #expect(q.recommended == 0)
        #expect(q.freeText)
        // The Ducklings are paused while the person decides, and the counts stay.
        let d = try #require(p.ducklings)
        #expect(d.paused && d.doneText == "2 of 4 done" && d.countText == "4 ducklings")
        #expect(p.now == nil)
        #expect(WorkCardPresentation.DucklingsLine.pausedText == "paused while you decide")
    }

    @Test @MainActor func recommendedMustPointAtAnOption() throws {
        var c = try #require(try mock().cards["t-ask"])
        c.need = .question(requestId: "r1", text: "Where?", options: ["a", "b"], recommended: 5)
        #expect(question(WorkCardPresentation(c))?.recommended == nil)
        c.need = .question(requestId: "r1", text: "Where?", options: ["a", "b"], recommended: nil)
        #expect(question(WorkCardPresentation(c))?.recommended == nil)
        c.need = .question(requestId: "r1", text: "Where?", options: ["a", "b"], recommended: 1)
        #expect(question(WorkCardPresentation(c))?.recommended == 1)
    }

    @Test func approvalShowsTheCommandAndWhy() throws {
        let p = try face("t-approve")
        #expect(p.edge)
        guard case .approval(let a)? = p.sections.first else { Issue.record("approval"); return }
        #expect(a.needLine == "Bean wants to run a command")
        #expect(a.command == "npx wrangler deploy --env staging")
        #expect(a.why == "Deploys the relay to staging so the backoff can be tried against the real queue.")
        #expect(a.buttons.map(\.title) == ["Allow once", "Deny"] && a.buttons[0].role == .primary)
        #expect(p.routingLine == "Sibhimanyu asked Bean \u{00B7} picked up \u{00B7} last worked 3d ago")
    }

    @Test func answeredCardSaysYouChoseAndLosesTheEdge() throws {
        let p = try face("t-answered")
        #expect(p.routingLine == "Sibhimanyu asked Hazel \u{00B7} you chose \"Money first: fees and refunds\"")
        #expect(!p.edge && p.mark == .working)
        #expect(p.now == WorkCardPresentation.NowLine(verb: "reading", code: "lib/refunds.ts"))
    }

    @Test func anAnsweredQuestionMomentNamesWhoChose() throws {
        var c = try #require(try mock().cards["t-ask"])
        c.status = .working
        c.moment = .question(
            requestId: "r1", text: "Where?", options: ["a", "b"], freeText: true,
            answered: WorkDecision(kind: .answer, choice: "b", by: .init(id: "u", name: "Asha"), at: 1))
        #expect(WorkCardPresentation(c).routingLine.hasSuffix("Asha chose \"b\""))
    }

    @Test func theTaskViewFillsWhatTheCardLacks() throws {
        var c = try #require(try mock().cards["t-audit"])
        c.ducklings = []; c.ducklingsDone = nil; c.ducklingsTotal = nil
        let view = Work.TaskView(
            id: "t-audit", pond: "p",
            status: .working(now: nil, ducklings: [Work.Duckling(id: "1", name: "auth", state: .done), Work.Duckling(id: "2", name: "fees", state: .running)]))
        let d = try #require(WorkCardPresentation(c, task: view).ducklings)
        #expect(d.items.map(\.name) == ["auth", "fees"] && d.doneText == "1 of 2 done")
        #expect(WorkCardPresentation(c).ducklings == nil)
    }

    // MARK: One working indicator

    @Test func onlyAWorkingCardAnimatesAndItAnimatesOnce() throws {
        let m = try mock()
        for (id, card) in m.cards {
            let p = WorkCardPresentation(card, now: m.now)
            #expect(p.mark.animates == (card.status == .working), "\(id)")
        }
        // Ducklings running on the card draw no motion of their own: the card's glyph is the Duck's one working mark.
        let working = WorkCardPresentation(try #require(m.cards["t-audit"]), now: m.now)
        #expect(working.ducklings?.items.filter { $0.state == .running }.count == 2)
        #expect(working.sections.isEmpty)
    }

    @Test func aDuckThatIsAskingGetsNoSecondQuestionRowBesideItsCard() throws {
        let m = try mock()
        let ask = try #require(m.cards["t-ask"])
        var thread = RoomThread(
            sessionId: ask.duck.sessionId, title: "Audit", state: .waiting, ask: RoomAsk(question: "Where should I start?", requestId: "r1"), name: "Hazel", isOpen: true)
        thread.duckId = ask.duck.duckId
        func messageIds(_ card: WorkCard?) -> [String] {
            var feed = RoomFeed()
            let task = RoomTask(id: ask.id, messageId: ask.postId, text: ask.title, state: .waiting, card: card)
            feed.apply(page: RoomPage(posts: [], latestSeq: 0, threads: [thread], turns: [], tasks: [task]))
            return RoomMessages.build(feed: feed).compactMap { item -> [String]? in if case .group(let g) = item { g.messages.map(\.id) } else { nil } }.flatMap { $0 }
        }
        // With the asking card in the feed the question is drawn once, there; without a card the thread's own ask row stays.
        #expect(!messageIds(ask).contains { $0.hasPrefix("ask:") })
        #expect(messageIds(nil).contains { $0.hasPrefix("ask:") })
    }

    // MARK: Plain Duck messages and the Room's words

    @Test func aDuckMessageIsClampedAtThreeLines() {
        #expect(RoomRowPlan.duckClampLines == 3)
        #expect(!RoomRowPlan.clampsDuckMessage("Staging is up. Sparkle appcast for 0.2.55 is ready whenever you are."))
        let long = "Quick note on the relay before anyone ships: the backoff I added doubles the wait on every failure up to 60 seconds, but the queue consumer still retries instantly when it restarts, so a crash loop would hammer the relay. I left that alone because it is a separate change and touches the deploy config, which I did not want to alter without asking."
        #expect(RoomRowPlan.clampsDuckMessage(long))
        // Paragraphs count: three short paragraphs with a blank line between each take five lines.
        #expect(RoomRowPlan.clampsDuckMessage("One.\n\nTwo.\n\nThree."))
        #expect(!RoomRowPlan.clampsDuckMessage("One.\nTwo.\nThree."))
        // The collapsed text is cut between lines or at a word, with an ellipsis, and never runs past three lines.
        let clip = RoomRowPlan.clip(long, lines: 3)
        #expect(clip.clipped && clip.shown.hasSuffix("\u{2026}") && RoomRowPlan.estimatedLines(clip.shown) <= 3)
        #expect(RoomRowPlan.clip("Short.", lines: 3) == RoomRowPlan.Clip(shown: "Short.", clipped: false))
    }

    @Test func theHoverPillIsReplyAndOpenThreadThenMore() {
        var m = RoomMessage(id: "m", at: 1, author: .duck(nil, sessionId: "s", fallbackName: "Hazel", agent: nil), parts: [.text("Morning.", .normal)])
        m.canMakeTask = true; m.postId = "p"
        let actions = RoomRowPlan.actions(for: m, text: "Morning.", canReply: true, threads: .init(reply: true, react: true), canOpenThread: true)
        #expect(actions == [.reply, .openThread, .react, .makeTask, .copy])
        #expect(actions.filter(RoomRowPlan.inPill) == [.reply, .openThread])
        // Without a thread to open the pill is Reply alone.
        #expect(RoomRowPlan.actions(for: m, text: "Morning.", canReply: true, threads: .init(reply: true, react: false)) == [.reply, .makeTask, .copy])
    }

    @Test func roomHeaderCountsAreTheDaemons() {
        let h = RoomCardsChrome.header(pond: "heresay", ducks: 3, counts: AttentionHeader(working: 2, needsYou: 1))
        #expect(h.title == "heresay" && h.subtitle == "Room \u{00B7} 3 Ducks" && h.working == "2 working" && h.needsYou == "1 needs you")
        // A count at zero is not drawn; one Duck is singular; no counts from an older daemon draws none.
        let quiet = RoomCardsChrome.header(pond: "heresay", ducks: 1, counts: AttentionHeader(working: 0, needsYou: 0))
        #expect(quiet.subtitle == "Room \u{00B7} 1 Duck" && quiet.working == nil && quiet.needsYou == nil)
        #expect(RoomCardsChrome.header(pond: " ", ducks: 0, counts: nil) == RoomCardsChrome.Header(title: "Room", subtitle: "Room", working: nil, needsYou: nil))
    }

    @Test func composerPlaceholderNamesADuck() {
        #expect(RoomCardsChrome.composerPlaceholder(duckNames: ["Hazel", "Bean"]) == "Message the Room, or @Hazel to start a Task")
        #expect(RoomCardsChrome.composerPlaceholder(duckNames: ["", " "]) == "Message the Room, or @mention a Duck to start a Task")
    }

    @Test func aPersonsMessageWithAThreadShowsRepliesAndTheDuck() {
        #expect(RoomThreads.summaryLine(count: 2, repliers: ["Hazel", "Hazel"]) == "2 replies \u{00B7} Hazel")
        #expect(RoomThreads.summaryLine(count: 1, repliers: ["Hazel"]) == "1 reply \u{00B7} Hazel")
    }
}
