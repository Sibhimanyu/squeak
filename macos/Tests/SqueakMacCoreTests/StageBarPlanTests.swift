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

    @Test func workingTakesTheStepFromTheCardWhenNoneIsGiven() {
        let p = plan(working: true, words: "Working", card: card(status: .working, step: "Editing a.ts"))
        #expect(p.liveLine == "now: Editing a.ts")
    }

    @Test func workingWithNoStepFallsBackToTheWords() {
        #expect(plan(working: true, step: "  ", words: "Working").liveLine == "Working")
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

    @Test func theLiveLineFollowsTheMocksWordsForEveryState() {
        let q = WorkMoment.question(requestId: "r1", text: "Which?", options: ["A"], freeText: false, answered: nil)
        let a = WorkMoment.approval(requestId: "r2", text: "Run", command: "ls", answered: nil)
        let table: [(String, String)] = [
            (line(.waiting), "ready"),
            (line(.working, working: true, step: "Moving the footer frame"), "now: Moving the footer frame"),
            (line(.asking, moment: q), "waiting for you"),
            (line(.asking, moment: a), "waiting for your OK"),
            (line(.done, moment: result()), "PR #214 is ready"),
            (line(.done, moment: result(pr: nil)), "waiting for you"),
            (line(.asking), "waiting for you"),
            (line(.failed), "failed"),
            (line(.done, moment: result(pr: .merged), outcome: "PR #214 merged", settled: true), "PR #214 merged"),
            (line(.failed, outcome: "Failed: tests did not pass", settled: true), "Failed: tests did not pass"),
        ]
        for (got, want) in table { #expect(got == want) }
    }

    @Test func aSettledCardWithNoOutcomeFallsBackToReady() {
        #expect(line(.done, settled: true) == "ready")
        #expect(line(.done, outcome: "  ", settled: true) == "ready")
    }

    @Test func anOutcomeIsOnlyShownOnceSettled() {
        // An unsettled card with an outcome (a PR still open) keeps what it waits for.
        #expect(line(.done, moment: result(), outcome: "PR #214 is up", settled: false) == "PR #214 is ready")
    }

    @Test func aLongOutcomeIsOneClippedLine() {
        let long = "Merged " + String(repeating: "word ", count: 60)
        #expect(line(.done, outcome: long, settled: true).count <= StageBarPlan.replyLimit)
    }

    @Test func theHeaderStatusIsTheMocksShortWords() {
        func header(_ status: WorkCardStatus, moment: WorkMoment? = nil, settled: Bool = false, working: Bool = false) -> String {
            plan(working: working, words: "Working", card: card(status: status, moment: moment), settled: settled).headerLine
        }
        let q = WorkMoment.question(requestId: "r1", text: "Which?", options: ["A"], freeText: false, answered: nil)
        #expect(header(.waiting) == "Pip ready")
        #expect(header(.working, working: true) == "Pip working")
        #expect(header(.asking, moment: q) == "Pip needs you")
        #expect(header(.done, moment: result()) == "Pip needs you")
        #expect(header(.done, settled: true) == "Pip finished")
        #expect(header(.failed) == "Pip failed")
        #expect(plan(card: nil).headerLine == "Pip ready")
    }

    // MARK: Header chat hint

    @Test func theHeaderChatHintIsAKeycapAndTheWordChat() {
        #expect(plan(drawer: .closed).chatKeycap == "\u{2318}\u{2191}")
        #expect(plan(drawer: .open).chatKeycap == "\u{2318}\u{2193}")
        #expect(StageBarPlan.chatHint == "chat")
    }

    // MARK: Tests pill

    @Test func aResultCarryingATestCountHasAPassedPill() {
        let moment = result(tests: .init(passed: 128, failed: 0, label: "128 passed"))
        let p = plan(card: card(status: .done, moment: moment))
        #expect(p.moment?.testsPill == StageMoment.TestsPill(text: "128 passed", failed: false))
    }

    @Test func aFailingRunIsAFailedPill() {
        let moment = result(tests: .init(passed: 120, failed: 3, label: "3 failed"))
        #expect(plan(card: card(status: .done, moment: moment)).moment?.testsPill == StageMoment.TestsPill(text: "3 failed", failed: true))
    }

    @Test func noTestCountMeansNoPill() {
        #expect(plan(card: card(status: .done, moment: result())).moment?.testsPill == nil)
        let q = WorkMoment.question(requestId: "r1", text: "?", options: ["A"], freeText: false, answered: nil)
        #expect(plan(card: card(status: .asking, moment: q)).moment?.testsPill == nil)
    }

    @Test func chatAffordanceFollowsTheDrawer() {
        #expect(plan(drawer: .closed).chatAffordance == "Chat \u{2318}\u{2191}")
        #expect(plan(drawer: .open).chatAffordance == "Collapse \u{2318}\u{2193}")
        // The button draws the word, then the shortcut as the Stage's keycap.
        #expect(plan(drawer: .closed).chatWord == "Chat" && plan(drawer: .closed).chatKeycap == "\u{2318}\u{2191}")
        #expect(plan(drawer: .open).chatWord == "Collapse" && plan(drawer: .open).chatKeycap == "\u{2318}\u{2193}")
    }

    @Test func lastReplyIsOneClippedLine() {
        #expect(plan(reply: "\n  First   line here\nsecond line").lastReply == "First line here")
        #expect(plan(reply: "   \n ").lastReply == nil)
        #expect(plan(reply: nil).lastReply == nil)
        let long = String(repeating: "word ", count: 60)
        let clipped = try! #require(plan(reply: long).lastReply)
        #expect(clipped.count <= StageBarPlan.replyLimit && clipped.hasSuffix("\u{2026}"))
    }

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

    @Test func noCardOrAPlainWorkingCardHasNoMoment() {
        #expect(plan(card: nil).moment == nil)
        #expect(plan(card: card(status: .working, step: "x")).moment == nil)
    }

    // MARK: Breadcrumb

    @Test func breadcrumbTitlesByWork() {
        func title(_ w: StageWork) -> String { StageBreadcrumb(pondName: "squeak", work: w).itemTitle }
        #expect(title(.file(root: "/r", path: "src/auth.ts")) == "src/auth.ts")
        #expect(title(.file(root: "/r", path: "/r/src/auth.ts")) == "src/auth.ts")
        #expect(title(.file(root: "/r", path: "/elsewhere/auth.ts")) == "auth.ts")
        #expect(title(.artifact(pond: "p", path: "/a/b/mock.png")) == "mock.png")
        #expect(title(.changes(session: "s", path: nil, stream: nil)) == "Changes")
        #expect(title(.changes(session: "s", path: "src/auth.ts", stream: nil)) == "Changes \u{00B7} auth.ts")
        #expect(title(.tool(.terminal)) == "Terminal")
        #expect(title(.tool(.notebook)) == "Memory")
    }

    /// Item 8: the Duck is on the path only when the work is that Duck's. Pond-level work reads "Pond / item".
    @Test func breadcrumbNamesTheDuckOnlyForDuckScopedWork() {
        func segments(_ w: StageWork, duck: String? = "Bean", root: String? = "/pond") -> [String] {
            StageBreadcrumb(pondName: "Pond", duckName: duck, work: w, pondRoot: root).segments
        }
        // Pond-level, even with a Duck on the bar.
        #expect(segments(.tool(.notebook)) == ["Pond", "Memory"])
        #expect(segments(.tool(.terminal)) == ["Pond", "Terminal"])
        #expect(segments(.tool(.tasks)) == ["Pond", "Tasks"])
        #expect(segments(.tool(.people)) == ["Pond", "People"])
        #expect(segments(.tool(.changes)) == ["Pond", "Changes"])
        #expect(segments(.tool(.files)) == ["Pond", "Files"])
        #expect(segments(.tool(.artifacts)) == ["Pond", "Canvas"])
        #expect(segments(.artifact(pond: "p", path: "/pond/mock.png")) == ["Pond", "mock.png"])
        #expect(segments(.file(root: "/pond", path: "/pond/src/a.ts")) == ["Pond", "src/a.ts"])
        // A Duck's own.
        #expect(segments(.changes(session: "s", path: nil, stream: nil)) == ["Pond", "Bean", "Changes"])
        #expect(segments(.changes(session: "s", path: "x/a.ts", stream: nil)) == ["Pond", "Bean", "Changes \u{00B7} a.ts"])
        #expect(segments(.file(root: "/stream", path: "/stream/a.ts")) == ["Pond", "Bean", "a.ts"])
        // No Duck known: never an empty segment.
        #expect(segments(.changes(session: "s", path: nil, stream: nil), duck: nil) == ["Pond", "Changes"])
        #expect(segments(.changes(session: "s", path: nil, stream: nil), duck: " ") == ["Pond", "Changes"])
        #expect(StageBreadcrumb(pondName: "Pond", duckName: "Bean", work: .tool(.notebook)).text == "Pond \u{203A} Memory")
    }

    // MARK: Open as tab

    private var everyWork: [StageWork] {
        RailTool.allCases.map { .tool($0) } + [
            .artifact(pond: "p", path: "/a/mock.png"), .file(root: "/r", path: "a.ts"),
            .changes(session: "s", path: nil, stream: nil), .changes(session: "s", path: "a.ts", stream: nil),
        ]
    }

    @Test func everyExpandedViewOffersOpenAsTabUnlessItIsAlreadyATab() {
        for work in everyWork {
            for host in [ExpandedHost.stage, .popout] {
                let plan = ExpandedHeaderPlan(work: work, host: host)
                #expect(plan.showsOpenAsTab, "\(work.id) in \(host)")
                #expect(plan.pinItem != nil)
                #expect(!ExpandedHeaderPlan(work: work, host: host, alreadyTab: true).showsOpenAsTab)
            }
            #expect(!ExpandedHeaderPlan(work: work, host: .tab).showsOpenAsTab, "\(work.id) as a tab")
        }
        for tool in RailTool.allCases {
            #expect(ExpandedHeaderPlan(tool: tool, host: .popout).pinItem == (StageWork.tool(tool).tabItem ?? .tool(tool)))
        }
    }
}
