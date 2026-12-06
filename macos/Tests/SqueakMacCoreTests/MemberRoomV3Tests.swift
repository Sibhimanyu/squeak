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

    @Test func aTaskWithoutACardKeepsTheOldTaskCard() throws {
        let t = #"{"id":"old","messageId":"p-old","state":"waiting","text":"Do it","createdAt":1000000,"updatedAt":1000001}"#
        let page = try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: [t]))
        var feed = RoomFeed()
        feed.apply(page: page)
        let items = RoomMessages.build(feed: feed, memberView: true)
        #expect(items.contains { if case .system(let s) = $0 { s.task?.taskId == "old" } else { false } })
        #expect(!items.contains { if case .work = $0 { true } else { false } })
    }

    @Test func aMemberCardDoesNotOfferShipOrAnOwnersChat() throws {
        let result = #"{"kind":"result","pr":{"number":9,"url":"https://x/9","state":"open"},"summary":"Ready"}"#
        let card = try JSONDecoder().decode(WorkCard.self, from: Data(cardJSON(id: "t1", status: "asking", moment: result).utf8))
        func titles(_ p: WorkCardPresentation) -> [String] {
            p.sections.flatMap { s -> [String] in if case .result(let r) = s { r.buttons.map(\.title) } else { [] } }
        }
        #expect(titles(WorkCardPresentation(card)).contains("Ship it"))
        #expect(!titles(WorkCardPresentation(card, memberView: true)).contains("Ship it"))
        #expect(titles(WorkCardPresentation(card, memberView: true)).contains("Ask for changes"))
    }

    @Test func theShelfDecodesAndABadItemIsDropped() throws {
        let shelf = ##","shelf":[{"id":"s1","kind":"canvas","title":"Plan","cardId":"t1","at":5},{"id":"s2","kind":"nonsense","cardId":"t1"},{"id":"s3","kind":"pr","title":"#9","url":"https://x/9","cardId":"t1","at":6}]"##
        let page = try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: [], extra: shelf))
        #expect(page.shelf?.map(\.id) == ["s1", "s3"])
        var feed = RoomFeed()
        feed.apply(page: page)
        #expect(feed.shelf.map(\.id) == ["s3", "s1"])
    }

    @Test func aPageWithNoShelfOrDecisionsDecodesAsBefore() throws {
        let page = try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: []))
        #expect(page.shelf == nil && page.decisions == nil)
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

    @Test func aNewPressAfterARefusalReplacesItsLine() throws {
        var feed = RoomFeed()
        feed.upsert(decision: decision("k1", state: .refused, line: "Already answered by Sibhi", at: 1))
        feed.upsert(decision: decision("k2", state: .pending, line: "Sent.", at: 2))
        #expect(feed.decision(forTasks: ["t1"])?.key == "k2")
        #expect(feed.decision(forTasks: ["other"]) == nil)
    }

    @Test func theRowCarriesTheDecisionForItsCardOrItsOpenChild() throws {
        let tasks = [taskJSON(cardJSON(id: "t1", moment: approval), id: "t1")]
        var feed = RoomFeed()
        feed.apply(page: try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: tasks)))
        feed.upsert(decision: decision(state: .pending, line: "Sent."))
        func row(member: Bool) -> RoomWorkRow? {
            RoomMessages.build(feed: feed, memberView: member).compactMap { if case .work(let w) = $0 { w } else { nil } }.first
        }
        #expect(row(member: true)?.decision?.state == .pending)
        #expect(row(member: false)?.decision == nil)
    }

    @Test func aPageCarriesDecisionsAndABadOneIsDropped() throws {
        let extra = #","decisions":[{"key":"k1","taskId":"t1","action":"allow","requestId":"r2","at":5,"state":"refused","line":"No"},{"key":"k2","taskId":"t1","state":"???"}]"#
        let page = try JSONDecoder().decode(RoomPage.self, from: pageJSON(tasks: [], extra: extra))
        #expect(page.decisions?.map(\.key) == ["k1"])
        var feed = RoomFeed()
        feed.apply(page: page)
        #expect(feed.decision(forTasks: ["t1"])?.errorLine == "No")
    }

    @Test func the202BodyCarriesTheDecision() async throws {
        let body = #"{"id":"q1","offline":false,"decision":{"key":"k9","taskId":"t1","action":"allow","requestId":"r2","at":7,"state":"pending","line":"Sent. Waiting for Sam’s Mac."}}"#
        let t = FakeTransport()
        await t.json("POST", "/native/ponds/p1/room/tasks/t1", status: 202, body)
        let host = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" })
        let out = try await RoomClient(host: host, member: true).decide(project: "p1", jobId: "t1", action: .allowRequest(requestId: "r2"))
        guard case .queued(let q) = out else { Issue.record("not queued: \(out)"); return }
        #expect(q.decision == decision("k9", state: .pending, line: "Sent. Waiting for Sam\u{2019}s Mac.", at: 7))
    }

    @Test func aStreamDecisionFrameIsAnEvent() async throws {
        let lines = [
            "event: hello", #"data: {"latestSeq":0}"#, "",
            "event: decision", #"data: {"key":"k1","taskId":"t1","action":"allow","at":9,"state":"refused","line":"Already answered by Sibhi"}"#, "",
        ]
        let host = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: FakeTransport(), tokenProvider: { "tok" },
            lineSource: { _ in AsyncThrowingStream { c in for l in lines { c.yield(l) }; c.finish() } })
        var seen: [RoomStreamEvent] = []
        for await e in RoomClient(host: host, member: true).events(project: "p1", sleep: { _ in }) {
            seen.append(e)
            if seen.count == 2 { break }
        }
        guard seen.count == 2, case .decision(let d) = seen[1] else { Issue.record("unexpected events: \(seen)"); return }
        #expect(d.state == .refused && d.line == "Already answered by Sibhi" && d.taskId == "t1")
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

    @Test func anItemWithAnActionOffersAllowOrAnswer() throws {
        let d = try digest("""
            [{"id":"a","kind":"needs-you","text":"Pip needs your OK","cardId":"t1","requestId":"r2","action":"allow"},
             {"id":"b","kind":"needs-you","text":"Pip has a question","cardId":"t2","requestId":"r1","action":"answer"},
             {"id":"c","kind":"landed","text":"Pip finished","cardId":"t3"},
             {"id":"d","kind":"needs-you","text":"Odd","cardId":"t4","requestId":"r4","action":"teleport"}]
            """)
        #expect(d.items[0].cardAction == .allow(taskId: "t1", requestId: "r2"))
        #expect(d.items[1].cardAction == .answer(taskId: "t2"))
        #expect(d.items[2].cardAction == nil && d.items[2].action == nil)
        #expect(d.items[3].cardAction == nil && d.items.count == 4)
    }

    @Test func anAllowWithoutARequestOrCardOffersNothing() throws {
        let d = try digest(#"[{"id":"a","kind":"needs-you","text":"x","cardId":"t1","action":"allow"},{"id":"b","kind":"needs-you","text":"y","action":"answer"}]"#)
        #expect(d.items.allSatisfy { $0.cardAction == nil })
    }
}
