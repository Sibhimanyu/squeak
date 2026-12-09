import Testing

@testable import SqueakMacCore

@Suite struct StageBarPlanTests {
    private let duck = WorkDuck(duckId: "d", name: "Pip", sessionId: "s1")
    private let asker = WorkPerson(kind: .person, id: "u", name: "Sibhi")

    private func card(
        status: WorkCardStatus, step: String? = nil, moment: WorkMoment? = nil
    ) -> WorkCardPresentation {
        WorkCardPresentation(WorkCard(id: "t", postId: "p", title: "Fix it", askedBy: asker, duck: duck, status: status, currentStep: step, moment: moment))
    }

    private func plan(
        working: Bool = false, step: String? = nil, words: String = "Waiting", reply: String? = nil, drawer: StageDrawer = .closed,
        card: WorkCardPresentation? = nil, name: String = "Pip", outcome: String? = nil, settled: Bool = false
    ) -> StageBarPlan {
        StageBarPlan(
            duckName: name, working: working, currentStep: step, statusWords: words, lastReply: reply, drawer: drawer, card: card,
            outcome: outcome, settled: settled)
    }

    @Test func workingShowsGlyphAndTheLiveStep() {
        let p = plan(working: true, step: "Running the tests", words: "Working")
        #expect(p.showsGlyph)
        #expect(p.liveLine == "now: Running the tests")
    }

    @Test func idleShowsNoGlyphAndNoStaleStep() {
        let p = plan(working: false, step: "stale step", words: "Done")
        #expect(!p.showsGlyph)
        #expect(p.liveLine == "ready")
    }

    // MARK: Live line in the mock's words

    private func result(pr: WorkMoment.PR.State? = .open, tests: WorkMoment.Tests? = nil, shipped: WorkDecision? = nil) -> WorkMoment {
        .result(pr: pr.map { WorkMoment.PR(number: 214, url: "https://x/214", state: $0) }, diffstat: nil, tests: tests, release: nil, summary: "Done", shipped: shipped)
    }

    private func line(_ status: WorkCardStatus, moment: WorkMoment? = nil, outcome: String? = nil, settled: Bool = false, working: Bool = false, step: String? = nil) -> String {
        plan(working: working, step: step, words: "Working", card: card(status: status, step: step, moment: moment), outcome: outcome, settled: settled).liveLine
    }

    @Test func aSettledCardWithNoOutcomeFallsBackToReady() {
        #expect(line(.done, settled: true) == "ready")
        #expect(line(.done, outcome: "  ", settled: true) == "ready")
    }

    @Test func anOutcomeIsOnlyShownOnceSettled() {
        // An unsettled card with an outcome (a PR still open) keeps what it waits for.
        #expect(line(.done, moment: result(), outcome: "PR #214 is up", settled: false) == "PR #214 is ready")
    }

    // MARK: Header chat hint

    // MARK: Tests pill

    // MARK: Moment

    @Test func aQuestionMomentCarriesTheCardsOwnButtons() throws {
        let m = WorkMoment.question(requestId: "r1", text: "Which branch?", options: ["Main", "Dev"], freeText: false, answered: nil)
        let p = plan(card: card(status: .asking, moment: m))
        guard case .question(let q)? = p.moment else { Issue.record("no question"); return }
        #expect(q.options.map(\.title) == ["Main", "Dev"])
        #expect(q.options[0].kind == .act(.answer(requestId: "r1", choice: "Main", text: nil)))
        #expect(p.moment?.buttons.count == 2)
    }

    @Test func anApprovalMomentIsAllowOnceAndDeny() {
        let m = WorkMoment.approval(requestId: "r2", text: "Run", command: "rm -rf x", answered: nil)
        let p = plan(card: card(status: .asking, moment: m))
        guard case .approval(let a)? = p.moment else { Issue.record("no approval"); return }
        #expect(a.buttons.map(\.title) == ["Allow once", "Deny"])
        #expect(a.buttons[0].kind == .act(.allowRequest(requestId: "r2")))
        #expect(a.command == "rm -rf x")
    }

    @Test func aResultMomentOffersShipAskAndOpen() {
        let pr = WorkMoment.PR(number: 214, url: "https://x/214", state: .open)
        let m = WorkMoment.result(pr: pr, diffstat: nil, tests: nil, release: nil, summary: "Done", shipped: nil)
        let p = plan(card: card(status: .done, moment: m))
        guard case .result(let r)? = p.moment else { Issue.record("no result"); return }
        #expect(r.buttons.map(\.title) == ["Open PR", "Ship it", "Ask for changes"])
        #expect(r.buttons[1].kind == .act(.ship))
    }

    @Test func answeredOrShippedMomentsAreHistoryNotMoments() {
        let by = WorkDecision.By(id: "u", name: "Sibhi")
        let answered = WorkDecision(kind: .answer, choice: "Main", by: by, at: 0)
        let q = WorkMoment.question(requestId: "r", text: "?", options: ["Main"], freeText: false, answered: answered)
        #expect(plan(card: card(status: .working, moment: q)).moment == nil)
        let shipped = WorkDecision(kind: .ship, by: by, at: 0)
        let r = WorkMoment.result(pr: .init(number: 1, url: "u", state: .merged), diffstat: nil, tests: nil, release: nil, summary: nil, shipped: shipped)
        #expect(plan(card: card(status: .done, moment: r)).moment == nil)
    }

    // MARK: Breadcrumb

    // MARK: Open as tab

}

@Suite struct StageCanvasPlanTests {
    private func render(session: String?) -> FigcraftState.Render {
        FigcraftState.Render(file: "/p/a.fig", renderPath: "/p/a.png", sessionId: session)
    }

    @Test func aFigcraftToolStepIsRecognisedByTheDaemonsWording() {
        #expect(StageFigcraftPlan.isFigcraftStep("Use figcraft move_frame"))
        #expect(StageFigcraftPlan.isFigcraftStep("Use Figcraft set_layout"))
        #expect(StageFigcraftPlan.isFigcraftStep("mcp__figcraft__move_frame"))
    }

}
