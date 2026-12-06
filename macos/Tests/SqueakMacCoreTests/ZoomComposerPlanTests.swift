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
}
