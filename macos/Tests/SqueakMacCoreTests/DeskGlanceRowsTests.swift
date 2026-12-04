import Foundation
import Testing
@testable import SqueakMacCore

// Slices 27.3 and 27.12 (spec 27): what a Needs-you row offers inline, the popout header, the usage meter, and the pinned
// question. The rows themselves come from `/state.deskGlance` (see DeskGlanceStateTests); these are the rules on top.

private func question(_ text: String, options: [String], multi: Bool = false, id: String = "q1") -> NativeRequest {
    let opts: [NativeJSON] = options.map { .object(["label": .string($0)]) }
    let q: NativeJSON = .object(["question": .string(text), "options": .array(opts), "multiSelect": .bool(multi)])
    return NativeRequest(id: id, kind: "question", payload: .object(["toolName": .string("AskUserQuestion"), "input": .object(["questions": .array([q])])]))
}

private func bash(_ command: String, id: String = "a1") -> NativeRequest {
    NativeRequest(id: id, kind: "tool", payload: .object(["toolName": .string("Bash"), "input": .object(["command": .string(command)])]))
}

@Suite struct DeskAnswersTests {
    @Test func aQuestionRequestOffersItsOptionsAndTheRequest() {
        let plan = DeskAnswers.plan(reason: "question", ask: "ignored", requests: [question("Sunrise or slate?", options: ["A · Sunrise", "B · Slate"])], agent: "Claude")
        #expect(plan == .question(text: "Sunrise or slate?", options: ["A · Sunrise", "B · Slate"], requestId: "q1"))
    }

    @Test func aQuestionInPlainWordsOffersAWrittenAnswerToTheChat() {
        let plan = DeskAnswers.plan(reason: "question", ask: "  Is Friday still the launch day? ", requests: [], agent: "Claude")
        #expect(plan == .question(text: "Is Friday still the launch day?", options: [], requestId: nil))
    }

    @Test func severalQuestionsOrMultiSelectOpenTheChat() {
        let two: NativeJSON = .object(["questions": .array([
            .object(["question": .string("One?"), "options": .array([])]),
            .object(["question": .string("Two?"), "options": .array([])]),
        ])])
        let several = NativeRequest(id: "q", kind: "question", payload: .object(["toolName": .string("AskUserQuestion"), "input": two]))
        #expect(DeskAnswers.plan(reason: "question", ask: "One?", requests: [several], agent: "Claude") == .openChat)
        #expect(DeskAnswers.plan(reason: "question", ask: nil, requests: [question("Pick", options: ["a"], multi: true)], agent: "Claude") == .openChat)
    }

    @Test func anApprovalOffersAllowOnceAndDenyForThatRequest() {
        let plan = DeskAnswers.plan(reason: "approval", ask: nil, requests: [bash("npm run migrate")], agent: "Claude")
        guard case .approval(let heading, let detail, let id) = plan else { Issue.record("not an approval: \(plan)"); return }
        #expect(id == "a1")
        #expect(detail == "npm run migrate")
        #expect(!heading.isEmpty)
    }

    @Test func anApprovalWithNoOpenRequestOpensTheChat() {
        #expect(DeskAnswers.plan(reason: "approval", ask: nil, requests: [], agent: "Claude") == .openChat)
    }

    @Test func aQuestionRowNeverTakesAnApprovalRequestForItsAnswer() {
        #expect(DeskAnswers.plan(reason: "question", ask: "Open a PR?", requests: [bash("ls")], agent: "Claude") == .openChat)
    }

    @Test func plansFailuresAndStallsOpenTheChat() {
        for reason in ["plan", "failed", "stalled", "looping", "access"] {
            #expect(DeskAnswers.plan(reason: reason, ask: "x", requests: [bash("ls")], agent: "Claude") == .openChat)
        }
    }

    @Test func theAnswerIsKeyedByTheQuestionsOwnWords() {
        #expect(DeskAnswers.answers(question: "Sunrise or slate?", answer: "B · Slate") == .object(["Sunrise or slate?": .string("B · Slate")]))
    }
}

@Suite struct DeskGlanceHeadlineTests {
    @Test func countsReadLikeTheMock() {
        #expect(DeskGlanceHeadline.text(needsYou: 3, working: 3) == "3 need you · 3 working")
        #expect(DeskGlanceHeadline.text(needsYou: 1, working: 0) == "1 needs you")
        #expect(DeskGlanceHeadline.text(needsYou: 0, working: 2) == "2 working")
        #expect(DeskGlanceHeadline.text(needsYou: 0, working: 0) == "All quiet")
    }

    @Test func theGlanceCountsWorkingDucksAcrossPonds() throws {
        let json = #"{"mood":"working","needsYou":[{"key":"k","reason":"question"}],"working":[{"pondId":"p","ducks":[{"key":"a"},{"key":"b"}]},{"pondId":null,"ducks":[{"key":"c"}]}]}"#
        let g = try JSONDecoder().decode(DeskGlanceState.self, from: Data(json.utf8))
        #expect(g.workingCount == 3)
        #expect(g.headline == "1 needs you · 3 working")
    }
}

@Suite struct DeskNeedsYouWordsTests {
    @Test func everyReasonHasASentenceAndAnUnknownOneReadsAsAQuestion() {
        for reason in ["approval", "plan", "looping", "stalled", "failed", "access", "question"] {
            #expect(!DeskNeedsYouWords.line(reason: reason).isEmpty)
        }
        #expect(DeskNeedsYouWords.line(reason: "approval") != DeskNeedsYouWords.line(reason: "failed"))
        #expect(DeskNeedsYouWords.line(reason: "something new") == DeskNeedsYouWords.line(reason: "question"))
    }
}

@Suite struct DeskUsageMeterTests {
    private let now = Date(timeIntervalSince1970: 1_000_000)

    @Test func theFiveHourWindowReadsUsedAndReset() {
        let w = UsageWindow(usedPercent: 41, resetsAt: now.addingTimeInterval(130 * 60))
        let meter = DeskUsageMeter.of(UsageSnapshot(claude: ProviderUsage(fiveHour: w, longWindow: nil, observedAt: now), codex: nil, todayCostUsd: nil, todayCostSessions: 0), now: now)
        #expect(meter == DeskUsageMeter(title: "5-hour window", fraction: 0.41, line: "41% used · resets in 2h 10m"))
    }

    @Test func aWindowThatResetSinceReadsZero() {
        let w = UsageWindow(usedPercent: 90, resetsAt: now.addingTimeInterval(-60))
        let meter = DeskUsageMeter.of(UsageSnapshot(claude: ProviderUsage(fiveHour: w, longWindow: nil, observedAt: now), codex: nil, todayCostUsd: nil, todayCostSessions: 0), now: now)
        #expect(meter?.fraction == 0)
        #expect(meter?.line == "Reset")
    }

    @Test func nothingSeenIsNoMeter() {
        #expect(DeskUsageMeter.of(nil, now: now) == nil)
    }
}

@Suite struct NeedsYouPinTests {
    @Test func aQuestionPlanOrApprovalRowPinsItsWords() {
        #expect(NeedsYouPin.textOnOpen(reason: "question", ask: " Open a PR? ") == "Open a PR?")
        #expect(NeedsYouPin.textOnOpen(reason: "plan", ask: "Approve the plan?") == "Approve the plan?")
    }

    @Test func aFailureOrAnEmptyAskPinsNothing() {
        #expect(NeedsYouPin.textOnOpen(reason: "failed", ask: "Open a PR?") == nil)
        #expect(NeedsYouPin.textOnOpen(reason: "question", ask: "  ") == nil)
        #expect(NeedsYouPin.textOnOpen(reason: "question", ask: nil) == nil)
    }

    @Test func itShowsOnlyWhileTheChatWaitsAndNoCardPinsTheRequest() {
        #expect(NeedsYouPin.visibleText(pinned: "Q?", hasLiveCard: false, stillWaiting: true) == "Q?")
        #expect(NeedsYouPin.visibleText(pinned: "Q?", hasLiveCard: true, stillWaiting: true) == nil)
        #expect(NeedsYouPin.visibleText(pinned: "Q?", hasLiveCard: false, stillWaiting: false) == nil)
        #expect(NeedsYouPin.visibleText(pinned: nil, hasLiveCard: false, stillWaiting: true) == nil)
    }
}
