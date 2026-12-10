import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct ComposerPlanTests {
    @Test func steeringIsTheDefaultTarget() {
        let plan = ZoomComposerPlan(.init(duckName: "Roti"))
        #expect(plan.placeholder == "Steer Roti, or ask a question")
        #expect(plan.chipText == "To Roti \u{00B7} steering")
        #expect(plan.chipKind == .steering)
        #expect(plan.hint == "Esc back to the Room")
        #expect(plan.hint?.contains("\u{2318}L") == false)
        #expect(plan.staleNote == nil)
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

    @Test func roomMentionPostsToTheRoomNotTheDuck() {
        let plan = ZoomComposerPlan(.init(mode: .roomMention(duckName: "Bean", asOf: nil), duckName: "Bean", phase: .question, approvals: .skipApprovals))
        #expect(plan.chipText == "To Room \u{00B7} @Bean")
        #expect(plan.chipKind == .roomMention)
        #expect(plan.placeholder == "Post to the Room, mentioning @Bean")
        #expect(plan.approvalsNote == nil)
        #expect(plan.staleNote == nil)
        #expect(plan.hint == "Esc back to the Room")
    }

}
