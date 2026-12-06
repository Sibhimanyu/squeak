import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct ZoomComposerPlanTests {
    private let utc = TimeZone(identifier: "UTC")!

    @Test func steeringIsTheDefaultTarget() {
        let plan = ZoomComposerPlan(.init(duckName: "Roti"))
        #expect(plan.placeholder == "Steer Roti, or ask a question")
        #expect(plan.chipText == "To Roti \u{00B7} steering")
        #expect(plan.chipKind == .steering)
        #expect(plan.hint == "Esc back to the Room")
        #expect(plan.hint?.contains("\u{2318}L") == false)
        #expect(plan.staleNote == nil)
    }

    @Test func aFullHeightTabHasNoBackToTheRoomHint() {
        #expect(ZoomComposerPlan(.init(duckName: "Roti", presentation: .fullHeight)).hint == nil)
        #expect(ZoomComposerPlan(.init(duckName: "Roti", presentation: .fullHeight)).chipText == "To Roti \u{00B7} steering")
    }

    @Test func aWorkingDuckIsStillSteered() {
        #expect(ZoomComposerPlan(.init(duckName: "Roti", phase: .working)).chipKind == .steering)
    }

    @Test func anOpenQuestionMakesTheChipAnswering() {
        for phase in [ComposerPhase.question, .approval, .plan] {
            let plan = ZoomComposerPlan(.init(duckName: "Pip", phase: phase))
            #expect(plan.chipText == "To Pip \u{00B7} answering")
            #expect(plan.chipKind == .answering)
            #expect(plan.placeholder != "Steer Pip, or ask a question")
        }
    }

    @Test func aNamelessDuckStillReads() {
        #expect(ZoomComposerPlan(.init(duckName: "  ")).chipText == "To the Duck \u{00B7} steering")
    }

    @Test func approvalsShowOnlyWhenSkipped() {
        for mode in [ComposerMode.ask, .acceptEdits, .plan] {
            #expect(ZoomComposerPlan(.init(duckName: "Roti", approvals: mode)).approvalsNote == nil)
        }
        #expect(ZoomComposerPlan(.init(duckName: "Roti", approvals: nil)).approvalsNote == nil)
        let note = ZoomComposerPlan(.init(duckName: "Roti", approvals: .skipApprovals)).approvalsNote
        #expect(note?.contains("Approvals are skipped") == true)
        #expect(note?.contains("Roti") == true)
    }

    @Test func roomMentionPostsToTheRoomNotTheDuck() {
        let plan = ZoomComposerPlan(.init(mode: .roomMention(duckName: "Bean", asOf: nil), duckName: "Bean", phase: .question, approvals: .skipApprovals))
        #expect(plan.chipText == "To Room \u{00B7} @Bean")
        #expect(plan.chipKind == .roomMention)
        #expect(plan.placeholder == "Post to the Room, mentioning @Bean")
        #expect(plan.approvalsNote == nil)
        #expect(plan.staleNote == nil)
        #expect(plan.hint == "Esc back to the Room")
    }

    @Test func aStaleMirrorSaysAsOfWhen() {
        let at = Date(timeIntervalSince1970: 9 * 3600 + 34 * 60)
        let plan = ZoomComposerPlan(.init(mode: .roomMention(duckName: "Bean", asOf: at), duckName: "Bean", timeZone: utc))
        #expect(plan.staleNote == "As of 9:34")
    }

    @Test func steeringNeverCarriesAStaleNote() {
        #expect(ZoomComposerPlan(.init(mode: .steer, duckName: "Bean", timeZone: utc)).staleNote == nil)
    }

    @Test func roomMentionFallsBackToTheDucksNameThenToJustRoom() {
        #expect(ZoomComposerPlan(.init(mode: .roomMention(duckName: "", asOf: nil), duckName: "Bean")).chipText == "To Room \u{00B7} @Bean")
        #expect(ZoomComposerPlan(.init(mode: .roomMention(duckName: "", asOf: nil), duckName: "")).chipText == "To Room")
    }

    @Test func theChipNamesTheDuckNeverTheChatTitle() {
        #expect(ZoomComposerPlan.duckName(cardDuck: "Bean", rosterName: "Other") == "Bean")
        #expect(ZoomComposerPlan.duckName(cardDuck: " ", rosterName: "Pip") == "Pip")
        #expect(ZoomComposerPlan.duckName(cardDuck: nil, rosterName: nil) == "")
        // With no name known the chip is "the Duck", not a title.
        #expect(ZoomComposerPlan(.init(duckName: ZoomComposerPlan.duckName(cardDuck: nil, rosterName: nil))).chipText == "To the Duck \u{00B7} steering")
        #expect(ZoomComposerPlan(.init(duckName: "Bean")).chipText == "To Bean \u{00B7} steering")
    }

    @Test func theLineUnderTheFieldNamesWhoCanSteerAndWhoSends() {
        #expect(ZoomComposerPlan(.init(duckName: "Bean", pondName: "heresay", youName: "Sibhi")).audienceNote
            == "Anyone in heresay can steer. Sending as Sibhi.")
        #expect(ZoomComposerPlan(.init(duckName: "Bean", pondName: "heresay")).audienceNote == "Anyone in heresay can steer.")
        #expect(ZoomComposerPlan(.init(duckName: "Bean", youName: "Sibhi")).audienceNote == "Sending as Sibhi.")
        #expect(ZoomComposerPlan(.init(duckName: "Bean")).audienceNote == nil)
        #expect(ZoomComposerPlan(.init(mode: .roomMention(duckName: "Bean", asOf: nil), duckName: "Bean", pondName: "heresay")).audienceNote == nil)
    }

    @Test func anOpenQuestionIsQuotedUnderTheAnsweringChip() {
        let plan = ZoomComposerPlan(.init(duckName: "Pip", phase: .question, question: "Ship 0.2.55 now,\n or wait for #214?"))
        #expect(plan.chipText == "To Pip \u{00B7} answering")
        #expect(plan.answersLine == "Answers \u{201C}Ship 0.2.55 now, or wait for #214?\u{201D}")
        #expect(ZoomComposerPlan(.init(duckName: "Pip", phase: .question)).answersLine == nil)
        #expect(ZoomComposerPlan(.init(duckName: "Pip", phase: .idle, question: "stale words")).answersLine == nil)
        let long = ZoomComposerPlan(.init(duckName: "Pip", phase: .question, question: String(repeating: "word ", count: 40)))
        #expect(long.answersLine?.hasSuffix("\u{2026}\u{201D}") == true)
    }

    @Test func theChipRowMovesAboveTheFieldOnlyWhileAnswering() {
        for phase in [ComposerPhase.question, .approval, .plan] {
            #expect(ZoomComposerPlan(.init(duckName: "Bean", phase: phase)).targetPosition == .above)
        }
        for phase in [ComposerPhase.idle, .working] {
            #expect(ZoomComposerPlan(.init(duckName: "Bean", phase: phase)).targetPosition == .below)
        }
        #expect(ZoomComposerPlan(.init(mode: .roomMention(duckName: "Bean", asOf: nil), duckName: "Bean", phase: .question)).targetPosition == .below)
        #expect(ZoomComposerPlan(.init(mode: .direct(duckName: "Bean", asOf: nil), duckName: "Bean")).targetPosition == .below)
    }
}
