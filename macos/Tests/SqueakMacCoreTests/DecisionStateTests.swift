import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct DecisionStateTests {
    @Test func pendingQuestionIsLive() {
        #expect(DecisionPhase.resolve(cardToolUseId: "t1", pendingToolUseId: "t1", answeredHereToolUseId: nil) == .live)
    }

    @Test func answeredByThisMac() {
        #expect(DecisionPhase.resolve(cardToolUseId: "t1", pendingToolUseId: nil, answeredHereToolUseId: "t1") == .answeredHere)
        #expect(DecisionPhase.resolve(cardToolUseId: "t1", pendingToolUseId: "t1", answeredHereToolUseId: "t1") == .answeredHere)
    }

    @Test func noLongerPendingAndNotAnsweredHereIsElsewhere() {
        #expect(DecisionPhase.resolve(cardToolUseId: "t1", pendingToolUseId: nil, answeredHereToolUseId: nil) == .answeredElsewhere)
        #expect(DecisionPhase.resolve(cardToolUseId: "t1", pendingToolUseId: "t2", answeredHereToolUseId: nil) == .answeredElsewhere)
        #expect(DecisionPhase.resolve(cardToolUseId: "t1", pendingToolUseId: "t2", answeredHereToolUseId: "t0") == .answeredElsewhere)
    }

}
