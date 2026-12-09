import Foundation
import Testing
@testable import SqueakMacCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

private func thread(_ id: String, _ state: String, _ age: Double, title: String? = nil, starter: String = "m1") -> PondThread {
    PondThread(id: id, title: title ?? id, starter: starter, starterName: "Aarav", state: state, updatedAt: t0.addingTimeInterval(-age))
}

@Suite("Pond home")
struct PondLogicTests {
    @Test func threadsGroupNeedsYouWorkingDoneNewestFirst() {
        let detail = PondDetail(
            pond: PondSummary(id: "p", name: "O"),
            members: [FlockMember(id: "m1", name: "Aarav", you: true)],
            threads: [thread("a", "idle", 10), thread("b", "working", 5), thread("c", "awaiting_answer", 50), thread("d", "error", 1), thread("e", "working", 60), thread("f", "blocked", 2)])
        let s = PondHomeThreads.sections(PondHomeThreads.fromPond(detail, localKey: { _ in nil }))
        #expect(s.map(\.group) == [.needsYou, .working, .done])
        #expect(s[0].threads.map(\.id) == ["f", "c"])
        #expect(s[1].threads.map(\.id) == ["b", "e"])
        // A failed thread is Done, not Needs you: nothing is invented as waiting.
        #expect(s[2].threads.map(\.id) == ["d", "a"])
    }

    @Test func aThreadYouStartedOpensYourLocalChatAndAnotherMembersDoesNot() {
        let key = SessionKey(provider: "squeak", hostSessionId: "s1")
        var mine = thread("t1", "idle", 0, starter: "m1"); mine.sessionId = "s1"
        var theirs = thread("t2", "idle", 0, starter: "m2"); theirs.sessionId = "s1"
        let detail = PondDetail(pond: PondSummary(id: "p", name: "O"), members: [FlockMember(id: "m1", name: "Me", you: true)], threads: [mine, theirs])
        let rows = PondHomeThreads.fromPond(detail, localKey: { $0 == "s1" ? key : nil })
        #expect(rows.first { $0.id == "t1" }?.local == key)
        #expect(rows.first { $0.id == "t2" }?.local == nil)
    }

    @Test func onlyTheDaemonsVerdictsDecideWhoMayDoWhat() {
        let owner = PondCan(PondVerdicts(map: ["invite": .allowed, "remove-member": .allowed, "message-duck": .allowed]))
        let member = PondCan(PondVerdicts(map: ["invite": .refused("Only the Owner can do that."), "message-duck": .allowed]))
        #expect(owner.allows(.invite) && owner.allows(.removeMember))
        #expect(!member.allows(.invite) && member.allows(.messageDuck))
        #expect(!PondCan().allows(.messageDuck))
        #expect(PondRole(raw: "nonsense") == .viewer && PondRole(raw: nil) == .viewer)
    }
}

@Suite("Pond holds and invites")
struct PondHoldTests {
    private let holds = [PondHold(requestId: "q1", by: "m1", byName: "Aarav", until: t0.addingTimeInterval(20))]

}

@Suite("Duck events")
struct ThreadEventTests {
    private func events(_ json: String) throws -> [ThreadEvent] { try JSONDecoder().decode(ThreadEventPage.self, from: Data(json.utf8)).events }

    @Test func everyEventTypeDecodes() throws {
        let e = try events(#"""
        {"events":[{"seq":1,"type":"user","by":"m1","text":"hi"},{"seq":2,"type":"thinking","text":"hm"},{"seq":3,"type":"tool","label":"Read a.ts","state":"done"},
        {"seq":4,"type":"question","requestId":"q","text":"Which?","options":["A","B"]},{"seq":5,"type":"approval","requestId":"a","label":"Run rm"},
        {"seq":6,"type":"resolved","requestId":"q"},{"seq":7,"type":"state","state":"working"},{"seq":8,"type":"changed","files":2,"added":5,"removed":1,"paths":["a","b"]},{"seq":9,"type":"???"}]}
        """#)
        #expect(e.count == 9)
        #expect(e[3].kind == .question(requestId: "q", text: "Which?", options: ["A", "B"]))
        #expect(e[7].kind == .changed(files: 2, added: 5, removed: 1, paths: ["a", "b"]))
        #expect(e[8].kind == .other("???"))
    }

    @Test func mergingAReplayAddsNothingTwiceAndResumesFromTheNewestSeq() {
        let a = ThreadEvent(seq: 1, kind: .agent(text: "a")), b = ThreadEvent(seq: 2, kind: .agent(text: "b")), c = ThreadEvent(seq: 3, kind: .agent(text: "c"))
        let merged = ThreadTimeline.merge([a, b], [b, c])
        #expect(merged.map(\.seq) == [1, 2, 3])
        #expect(ThreadTimeline.resumeSeq(merged) == 3 && ThreadTimeline.resumeSeq([]) == 0)
    }

    @Test func approvalsAreReadOnlyAndNameTheStarter() {
        #expect(PondThreadRules.approvalLine(starterName: "Aarav", isStarter: false) == "Waiting for Aarav to approve")
        #expect(PondThreadRules.approvalLine(starterName: "", isStarter: false) == "Waiting for the starter to approve")
        #expect(PondThreadRules.canTogglePrivate(starter: "m1", me: "m1") && !PondThreadRules.canTogglePrivate(starter: "m1", me: "m2") && !PondThreadRules.canTogglePrivate(starter: "m1", me: nil))
        #expect(PondThreadRules.composerPlaceholder(role: .viewer, working: true) == "You\u{2019}re a viewer: you can read but not send.")
    }
}
