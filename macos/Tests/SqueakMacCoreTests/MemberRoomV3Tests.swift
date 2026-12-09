import Foundation
import Testing

@testable import SqueakMacCore

// Member Room v3 (contract: .context/member-room-contract.md): a Member's page carries work cards and a Shelf, and the Member's
// daemon says what became of each decision (pending, applied, refused, failed). The Mac only draws what it is told.

private func cardJSON(
    id: String, status: String = "asking", moment: String? = nil, settled: Bool = false, outcomeText: String? = nil, startedAt: Int64 = 1_000_000,
    endedAt: Int64? = nil, duck: String = "Pip", version: Int = 1
) -> String {
    var parts = [
        #""id":"\#(id)","postId":"p-\#(id)","title":"Task \#(id)","status":"\#(status)","stepCount":2,"version":\#(version)"#,
        #""askedBy":{"kind":"person","id":"owner","name":"Sibhi"},"duck":{"duckId":"d-\#(duck)","name":"\#(duck)","sessionId":""}"#,
        #""startedAt":\#(startedAt)"#,
    ]
    if settled { parts.append(#""settled":true,"outcome":"Done""#) }
    if let outcomeText { parts.append(#""outcomeText":"\#(outcomeText)""#) }
    if let endedAt { parts.append(#""endedAt":\#(endedAt)"#) }
    if let moment { parts.append(#""moment":\#(moment)"#) }
    return "{\(parts.joined(separator: ","))}"
}

private func taskJSON(_ card: String, id: String, state: String = "working") -> String {
    #"{"id":"\#(id)","messageId":"p-\#(id)","state":"\#(state)","text":"Task \#(id)","createdAt":1000000,"updatedAt":1000001,"card":\#(card)}"#
}

private let approval = #"{"kind":"approval","requestId":"r2","text":"Run","command":"ls"}"#
private let question = #"{"kind":"question","requestId":"r1","text":"Which?","options":["A","B"],"freeText":true}"#

private func pageJSON(tasks: [String], extra: String = "") -> Data {
    Data(#"{"posts":[],"latestSeq":0,"threads":[],"tasks":[\#(tasks.joined(separator: ","))],"canPost":true\#(extra)}"#.utf8)
}

private func decision(_ key: String = "k1", task: String = "t1", state: MemberDecision.State, line: String? = nil, at: Int64 = 2_000_000) -> MemberDecision {
    MemberDecision(key: key, taskId: task, action: "allow", requestId: "r2", at: at, state: state, line: line)
}

private func approvalCard(id: String = "t1") throws -> WorkCard {
    try JSONDecoder().decode(WorkCard.self, from: Data(cardJSON(id: id, moment: approval).utf8))
}

private func buttonStates(_ p: WorkCardPresentation) -> [WorkCardPresentation.Button.State] {
    guard case .approval(let a)? = p.sections.first else { return [] }
    return a.buttons.map(\.state)
}

@Suite("Member Room v3: cards and Shelf")
struct MemberRoomV3PageTests {
    @Test func aMemberPageWithCardsDecodesAndSettledCardsGroup() throws {
        let tasks = [
            taskJSON(cardJSON(id: "a", status: "done", settled: true, outcomeText: "Fixed the timer", startedAt: 1_000_000, endedAt: 1_060_000), id: "a", state: "done"),
            taskJSON(cardJSON(id: "b", status: "done", settled: true, outcomeText: "Wrote the test", startedAt: 1_070_000, endedAt: 1_120_000), id: "b", state: "done"),
            taskJSON(cardJSON(id: "c", moment: approval, startedAt: 1_200_000), id: "c"),
        ]
        let page = try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: tasks))
        #expect(page.tasks?.count == 3 && page.tasks?.allSatisfy { $0.card != nil } == true)
        #expect(page.tasks?[0].card?.duck.sessionId == "")
        var feed = RoomFeed()
        feed.apply(page: page)
        let items = RoomWorkMessages.group(RoomMessages.build(feed: feed, memberView: true))
        let rows = items.compactMap { item -> RoomWorkRow? in if case .work(let w) = item { w } else { nil } }
        #expect(rows.map(\.card.id) == ["a", "b", "c"])
        #expect(rows.allSatisfy { $0.memberView })
        // Two settled cards of one Duck close together read as one run; the open one is a live card.
        #expect(rows.map(\.continuesGroup) == [false, true, false])
        #expect(WorkCardPresentation.isSettled(rows[0].card) && !WorkCardPresentation.isSettled(rows[2].card))
        // No old Task card beside a card.
        #expect(!items.contains { if case .system(let s) = $0 { s.task != nil } else { false } })
    }

    @Test func theShelfDecodesAndABadItemIsDropped() throws {
        let shelf = ##","shelf":[{"id":"s1","kind":"canvas","title":"Plan","cardId":"t1","at":5},{"id":"s2","kind":"nonsense","cardId":"t1"},{"id":"s3","kind":"pr","title":"#9","url":"https://x/9","cardId":"t1","at":6}]"##
        let page = try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: [], extra: shelf))
        #expect(page.shelf?.map(\.id) == ["s1", "s3"])
        var feed = RoomFeed()
        feed.apply(page: page)
        #expect(feed.shelf.map(\.id) == ["s3", "s1"])
    }

}

@Suite("Member Room v3: decisions")
struct MemberDecisionTests {
    @Test func pendingHoldsTheButtonsWithItsLineThenAppliedFreesThem() throws {
        let card = try approvalCard()
        var feed = RoomFeed()
        feed.upsert(decision: decision(state: .pending, line: "Sent. Waiting for Sam\u{2019}s Mac."))
        let held = WorkCardPresentation(card, decision: feed.decision(forTasks: ["t1"]), memberView: true)
        #expect(buttonStates(held) == [.disabled, .disabled])
        #expect(held.note == "Sent. Waiting for Sam\u{2019}s Mac." && held.error == nil)

        feed.upsert(decision: decision(state: .applied))
        let done = WorkCardPresentation(card, decision: feed.decision(forTasks: ["t1"]), memberView: true)
        #expect(buttonStates(done) == [.idle, .idle] && done.note == nil && done.error == nil)
    }

    @Test func aPressedButtonReadsAsWorkingWhileItsDecisionIsPending() throws {
        let card = try approvalCard()
        let allow = RoomTaskAction.allowRequest(requestId: "r2")
        let p = WorkCardPresentation(card, local: RoomTaskLocal(pending: allow, sentAt: Date()), decision: decision(state: .pending, line: "Sent."), memberView: true)
        #expect(buttonStates(p) == [.inFlight, .disabled])
        // The 20 s wait never frees a button the Member's daemon still holds.
        let late = WorkCardPresentation(
            card, local: RoomTaskLocal(pending: allow, sentAt: Date(timeIntervalSinceNow: -60)), decision: decision(state: .pending, line: "Sent."), memberView: true)
        #expect(buttonStates(late) == [.inFlight, .disabled])
    }

    @Test func refusedShowsTheOwnersWordsAndFreesTheButtons() throws {
        let card = try approvalCard()
        var feed = RoomFeed()
        feed.beginJob("t1", action: .allowRequest(requestId: "r2"))
        feed.sentToOwner("t1", at: Date())
        feed.upsert(decision: decision(state: .pending, line: "Sent."))
        feed.upsert(decision: decision(state: .refused, line: "Already answered by Sibhi"))
        #expect(feed.jobLocal["t1"] == nil)
        let p = WorkCardPresentation(card, local: feed.jobLocal["t1"], decision: feed.decision(forTasks: ["t1"]), memberView: true)
        #expect(p.error == "Already answered by Sibhi" && p.note == nil)
        #expect(buttonStates(p) == [.idle, .idle])
    }

    @Test func failedSaysCouldntSendAndAPendingLateNeverUndoesIt() throws {
        let card = try approvalCard()
        var feed = RoomFeed()
        feed.upsert(decision: decision(state: .failed, line: "Couldn\u{2019}t send. Try again."))
        feed.upsert(decision: decision(state: .pending, line: "Sent."))
        let p = WorkCardPresentation(card, decision: feed.decision(forTasks: ["t1"]), memberView: true)
        #expect(p.error == "Couldn\u{2019}t send. Try again." && buttonStates(p) == [.idle, .idle])
        // A failed decision with no words still says something.
        #expect(MemberDecision(key: "k", taskId: "t1", state: .failed).errorLine == "Couldn\u{2019}t send. Try again.")
    }

    @MainActor @Test func theSessionTakesAStreamedDecisionAndFreesTheCard() async throws {
        let fake = FakeRoomClient()
        let tasks = [taskJSON(cardJSON(id: "t1", moment: approval), id: "t1")]
        fake.answerPages(try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: tasks)))
        let s = RoomSession(projectId: "pond", member: true, port: fake, clock: FakeClock(maxTicks: 1000), engineUpdating: { _ in false })
        let run = Task { await s.run() }
        for _ in 0..<2000 where s.phase != .ready { await Task.yield() }
        s.feed.beginJob("t1", action: .allowRequest(requestId: "r2"))
        fake.yield(.decision(decision(state: .refused, line: "You can\u{2019}t decide on cards in this Pond")))
        for _ in 0..<2000 where s.feed.decision(forTasks: ["t1"]) == nil { await Task.yield() }
        fake.endStream()
        await run.value
        #expect(s.feed.decision(forTasks: ["t1"])?.state == .refused)
        #expect(s.feed.jobLocal["t1"] == nil)
    }
}

@Suite("Member Room v3: away")
struct MemberAwayTests {
    private func digest(_ items: String) throws -> AwayDigest {
        try #require(AwayDigest.decode(Data(#"{"since":0,"items":\#(items)}"#.utf8)))
    }

}
