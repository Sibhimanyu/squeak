import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct WorkbenchTranscriptTests {
    private func step(_ kind: String, _ text: String, _ s: Double? = nil) -> ActivityStep {
        ActivityStep(kind: kind, text: text, at: s.map { Date(timeIntervalSince1970: 1_000 + $0) })
    }

    @Test func finishedTurnFoldsEverything() {
        let steps = [step("thinking", "plan", 0), step("tool", "Read a.ts", 8), step("tool", "Edit a.ts", 10), step("note", "done", 12)]
        let block = TurnFolding.block(steps: steps, working: false)
        #expect(block.shown.isEmpty)
        #expect(block.foldTitle == "Worked · 3 steps")
    }

    @Test func workingTurnListsNewestAndFoldsOlder() {
        let steps = (0..<9).map { step("tool", "Read f\($0).ts", Double($0)) }
        let block = TurnFolding.block(steps: steps, working: true, keepRecent: 6)
        #expect(block.shown.count == 6)
        #expect(block.foldTitle == "Worked · 3 steps")
    }

    @Test func newestThinkingIsLiveWhileWorking() {
        let block = TurnFolding.block(steps: [step("thinking", "hm", 0)], working: true)
        guard case .thinking(_, _, _, let live) = block.shown[0] else { Issue.record("shape"); return }
        #expect(live)
    }

    @Test func youNotesAndBackgroundAreNotSteps() {
        let steps = [step("you", "hi"), step("note", "text"), step("background", "x finished"), step("tool", "Read a.ts")]
        #expect(TurnFolding.block(steps: steps, working: false).folded.count == 1)
    }

    @Test func turnStartIsYourNewestMessage() {
        let t = Date(timeIntervalSince1970: 500)
        let m = [ChatMessage(id: "1", role: .user, text: "a", at: t), ChatMessage(id: "2", role: .assistant, text: "b", at: t + 5)]
        #expect(TurnFolding.turnStart(messages: m, steps: []) == t)
        #expect(TurnFolding.turnStart(messages: [], steps: [step("tool", "x", 3)]) == Date(timeIntervalSince1970: 1_003))
    }

}
