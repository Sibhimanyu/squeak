import Foundation
import Testing
@testable import SqueakMacCore

// What a finished turn keeps after a restart: its steps, filed under the turn its messages carry.

private func row(_ seq: Int, _ role: String, _ kind: String, _ json: String) -> NativeMessage {
    NativeMessage(seq: seq, role: role, kind: kind, payload: NativeJSON.parse(json)!, createdAt: Date(timeIntervalSince1970: 1_800_000_000 + Double(seq) * 30))
}

private func claude(_ seq: Int, _ block: String) -> NativeMessage {
    row(seq, "agent", "assistant", #"{"type":"assistant","message":{"id":"m\#(seq)","content":[\#(block)]}}"#)
}

/// Two Claude turns, then a Codex-shaped third, with a user row that starts each.
private func chat() -> [NativeMessage] {
    [
        row(1, "user", "user/text", #"{"text":"first"}"#),
        claude(2, #"{"type":"thinking","thinking":"Plan it."}"#),
        claude(3, #"{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"ls"}}"#),
        row(4, "agent", "user", #"{"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":"a\nb"}]}}"#),
        claude(5, #"{"type":"text","text":"Done one."}"#),
        row(6, "agent", "system/api_retry", #"{"attempt":1,"max_retries":3,"retry_delay_ms":1000}"#),
        row(7, "user", "user/text", #"{"text":"second"}"#),
        claude(8, #"{"type":"tool_use","id":"t2","name":"Read","input":{"file_path":"/w/a.ts"}}"#),
        claude(9, #"{"type":"text","text":"Done two."}"#),
        row(10, "user", "user/text", #"{"text":"third"}"#),
        row(11, "agent", "item/commandExecution", #"{"id":"c1","command":"/bin/bash -lc 'npm test'","exitCode":0,"aggregatedOutput":"ok"}"#),
        row(12, "agent", "item/agentMessage", #"{"text":"Done three."}"#),
    ]
}

@Suite struct PastTurnsTests {
    @Test func stepsAreFiledUnderTheirOwnTurn() {
        let m = NativeTranscript.map(chat())
        #expect(Set(m.turnSteps.keys) == ["t1", "t7", "t10"])
        #expect(m.turnSteps["t1"]?.map(\.kind) == ["you", "thinking", "tool", "note"])
        #expect(m.turnSteps["t7"]?.map(\.text) == ["second", "Read a.ts", "Done two."])
        #expect(m.turnSteps["t10"]?.compactMap { $0.kind == "tool" ? $0.text : nil } == ["npm test"])
    }

    @Test func rowsThatBeginMidTurnFileTheirStepsApart() {
        let m = NativeTranscript.map(Array(chat().dropFirst(2).prefix(4)))
        #expect(m.turnSteps[NativeTranscript.headTurn]?.map(\.kind) == ["tool", "note"])
        #expect(m.turnSteps["t1"] == nil)
    }

    @Test func aPageStartsAtAPersonsMessageSoNoTurnIsSplit() {
        let msgs = NativeTranscript.map(chat()).messages  // user, a, user, a, user, a
        // Asking for 3 would start at the second user message's answer: it moves back to the person's message.
        #expect(NativeAdapter.pageStart(msgs, limit: 3, exhausted: true) == 2)
        #expect(NativeAdapter.pageStart(msgs, limit: 4, exhausted: true) == 2)
        #expect(NativeAdapter.pageStart(msgs, limit: 6, exhausted: true) == 0)
        // Too few rows read to know: more are needed unless the start of the chat was reached.
        #expect(NativeAdapter.pageStart(msgs, limit: 6, exhausted: false) == nil)
        #expect(NativeAdapter.pageStart(Array(msgs.dropFirst()), limit: 5, exhausted: false) == nil)
    }

    @Test func aPageCarriesOnlyItsOwnTurns() {
        let m = NativeTranscript.map(chat())
        let page = NativeAdapter.page(m, from: 2, exhausted: true, cursor: nil)
        #expect(Set(page.turns.keys) == ["t7", "t10"])
        #expect(page.nextBefore == "7")
        #expect(NativeAdapter.page(m, from: 0, exhausted: true, cursor: nil).nextBefore == nil)
    }

}
