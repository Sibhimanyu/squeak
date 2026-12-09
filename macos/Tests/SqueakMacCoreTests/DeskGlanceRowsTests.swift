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

    @Test func plansFailuresAndStallsOpenTheChat() {
        for reason in ["plan", "failed", "stalled", "looping", "access"] {
            #expect(DeskAnswers.plan(reason: reason, ask: "x", requests: [bash("ls")], agent: "Claude") == .openChat)
        }
    }

}

@Suite struct DeskUsageMeterTests {
    private let now = Date(timeIntervalSince1970: 1_000_000)

    @Test func theFiveHourWindowReadsUsedAndReset() {
        let w = UsageWindow(usedPercent: 41, resetsAt: now.addingTimeInterval(130 * 60))
        let meter = DeskUsageMeter.of(UsageSnapshot(claude: ProviderUsage(fiveHour: w, longWindow: nil, observedAt: now), codex: nil, todayCostUsd: nil, todayCostSessions: 0), now: now)
        #expect(meter == DeskUsageMeter(title: "5-hour window", fraction: 0.41, line: "41% used · resets in 2h 10m"))
    }

}

@Suite struct NeedsYouPinTests {
    @Test func aQuestionPlanOrApprovalRowPinsItsWords() {
        #expect(NeedsYouPin.textOnOpen(reason: "question", ask: " Open a PR? ") == "Open a PR?")
        #expect(NeedsYouPin.textOnOpen(reason: "plan", ask: "Approve the plan?") == "Approve the plan?")
    }

    @Test func itShowsOnlyWhileTheChatWaitsAndNoCardPinsTheRequest() {
        #expect(NeedsYouPin.visibleText(pinned: "Q?", hasLiveCard: false, stillWaiting: true) == "Q?")
        #expect(NeedsYouPin.visibleText(pinned: "Q?", hasLiveCard: true, stillWaiting: true) == nil)
        #expect(NeedsYouPin.visibleText(pinned: "Q?", hasLiveCard: false, stillWaiting: false) == nil)
        #expect(NeedsYouPin.visibleText(pinned: nil, hasLiveCard: false, stillWaiting: true) == nil)
    }
}

// `/state.deskGlance` decodes; the fixture is written by the daemon test, never by hand.
private func glanceFixture() throws -> Data {
    let url = try #require(Bundle.module.url(forResource: "state", withExtension: "json", subdirectory: "desk-glance"))
    return try Data(contentsOf: url)
}

@Suite struct DeskGlanceStateTests {
    @Test func decodesTheDaemonsRealGlance() throws {
        let state = try JSONDecoder().decode(DaemonState.self, from: glanceFixture())
        let glance = try #require(state.deskGlance)
        #expect(glance.mood == .needsYou)
        #expect(glance.needsYou.map(\.key) == ["d"])
        #expect(glance.needsYou.first?.duckName == "Moss")
        #expect(glance.needsYou.first?.reason == "question")
        #expect(glance.needsYou.first?.urgency == "now")
        #expect(glance.needsYou.first?.ask == "Want me to open a PR?")
        #expect(glance.needsYou.first?.since != nil)
        // Pond order and Duck order are the daemon's; a chat in no Pond is a group with a nil id.
        #expect(glance.working.map(\.pondId) == ["p-stutalk", nil, "p-other"])
        #expect(glance.working.first?.ducks.map(\.key) == ["a", "b"])
        #expect(glance.working.first?.ducks.first?.line == "Editing the router")
        #expect(glance.rooms == [.init(pondId: "p-stutalk", unread: 3, mentions: 1), .init(pondId: "p-quiet", unread: 2, mentions: 0)])
    }

    @Test func aDaemonWithoutItLeavesItNil() throws {
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[]}"#.utf8))
        #expect(state.deskGlance == nil)
    }
}
