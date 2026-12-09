import Foundation
import Testing
@testable import SqueakMacCore

@Suite("The model in the working row and subagent rows")
struct ModelInRowsTests {
    @Test("The working row carries the model after the state's words; unknown is omitted")
    func line() {
        #expect(ChatIndicator.working.line(workingLabel: "Working…", model: "Opus 5.5 · 1M") == "Working… · Opus 5.5 · 1M")
        #expect(ChatIndicator.idle.line(workingLabel: "Running tests…", model: "Opus 5.5") == nil)
        #expect(ChatIndicator.waitingApproval.line(workingLabel: "x", model: "Opus 5.5") == "Waiting for you to allow a command · Opus 5.5")
        #expect(ChatIndicator.background(3).line(workingLabel: "x", model: "Opus 5.5") == "Waiting for 3 background tasks · Opus 5.5")
        #expect(ChatIndicator.background(1).line(workingLabel: "x", model: nil) == "Waiting for 1 background task")
        #expect(ChatIndicator.working.line(workingLabel: "Working…", model: "  ") == "Working…")
        #expect(ChatIndicator.sending.line(workingLabel: "Working…", model: "Opus 5.5") == "Sending…")
        #expect(ChatIndicator.idle.line(workingLabel: "Working…", model: "Opus 5.5") == nil)
    }

    @Test("A native Agent call's row text carries no model: the host's duckling record does")
    func nativeLabel() {
        let input = NativeJSON.object(["description": .string("Ship 2.23.9"), "model": .string("haiku")])
        #expect(NativeTranscript.claudeLabel("Agent", input) == "Start Ship 2.23.9")
        let bare = NativeJSON.object(["description": .string("Ship 2.23.9")])
        #expect(NativeTranscript.claudeLabel("Task", bare) == "Start Ship 2.23.9")
    }

}
