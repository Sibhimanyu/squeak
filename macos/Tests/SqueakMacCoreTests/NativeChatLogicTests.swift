import XCTest
@testable import SqueakMacCore

final class NativeChatLogicTests: XCTestCase {

    func testBashApprovalCard() {
        let r = NativeRequest(id: "r1", kind: "tool", payload: .parse(#"{"toolName":"Bash","input":{"command":"rm -rf x","description":"Clearing the cache"},"title":"Run a command that deletes a folder"}"#)!)
        let c = NativeCards.card(r, agent: "Claude")
        XCTAssertEqual(c.kind, .approval)
        XCTAssertEqual(c.approval?.tool, "Bash")
        XCTAssertEqual(c.approval?.command, "rm -rf x")
        XCTAssertEqual(c.approval?.reason, "Clearing the cache")
        XCTAssertEqual(c.approval?.heading, "Run a command that deletes a folder")
    }

    func testEditApprovalShowsPathNotCommand() {
        let r = NativeRequest(id: "r1", kind: "tool", payload: .parse(#"{"toolName":"Edit","input":{"file_path":"/a/b.ts"}}"#)!)
        let c = NativeCards.card(r, agent: "Claude")
        XCTAssertNil(c.approval?.command)
        XCTAssertEqual(c.approval?.target, "/a/b.ts")
        XCTAssertEqual(c.approval?.heading, "Claude wants to edit a file")
    }

    func testPlanAndQuestionCards() {
        let plan = NativeRequest(id: "p", kind: "plan", payload: .parse(###"{"toolName":"ExitPlanMode","input":{"plan":"## Do it\n1. a"}}"###)!)
        XCTAssertEqual(NativeCards.card(plan, agent: "Claude").plan?.markdown, "## Do it\n1. a")
        let q = NativeRequest(id: "q", kind: "question", payload: .parse(#"{"toolName":"AskUserQuestion","input":{"questions":[{"question":"Which?","options":[{"label":"A (Recommended)","description":"x"},{"label":"B"}]}]}}"#)!)
        let c = NativeCards.card(q, agent: "Claude")
        XCTAssertEqual(c.kind, .question)
        XCTAssertEqual(c.question?.options.map(\.title), ["A", "B"])
        XCTAssertEqual(c.question?.options.first?.recommended, true)
        XCTAssertEqual(c.questionTexts, ["Which?"])
    }

    func testCodexCommandCard() {
        let r = NativeRequest(id: "c", kind: "command", payload: .parse(#"{"command":"/bin/zsh -lc 'npm test'","reason":"run tests"}"#)!)
        let c = NativeCards.card(r, agent: "Codex")
        XCTAssertEqual(c.approval?.command, "npm test")
        XCTAssertEqual(c.approval?.reason, "run tests")
    }

    func testNewestRequestIsTheCard() {
        let a = NativeRequest(id: "new", kind: "tool", payload: .null, createdAt: Date(timeIntervalSince1970: 200))
        let b = NativeRequest(id: "old", kind: "tool", payload: .null, createdAt: Date(timeIntervalSince1970: 100))
        XCTAssertEqual(NativeCards.card(for: [a, b], agent: "Claude")?.id, "new")
        XCTAssertEqual(NativeCards.card(for: [b, a], agent: "Claude")?.id, "new")
        XCTAssertNil(NativeCards.card(for: [], agent: "Claude"))
    }

    func testQuestionFlowCollectsAnswers() {
        var f = NativeQuestionFlow(texts: ["Q1", "Q2"])
        XCTAssertFalse(f.answer("A"))
        XCTAssertTrue(f.answer("B"))
        XCTAssertEqual(f.json, .object(["Q1": .string("A"), "Q2": .string("B")]))
    }

}
