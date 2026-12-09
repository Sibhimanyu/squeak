import SqueakCore
import XCTest
@testable import SqueakUI

final class ChatTimelineTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func iso(_ ago: TimeInterval) -> String {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: now.addingTimeInterval(-ago))
    }

    func session(_ state: String, turn: String? = "t1", message: String? = nil, detail: String? = nil,
                 steps: [PhoneSnapshot.Step] = [], ago: TimeInterval = 600, conductor: Bool = true) -> PhoneSnapshot.Session {
        PhoneSnapshot.Session(
            key: "k", conductorSessionId: conductor ? "c1" : nil, label: "repo · branch", agent: "claude", state: state,
            lastActivityAt: iso(ago), detail: detail, git: nil, contextPercent: nil, turnId: turn, message: message, choices: nil,
            activity: steps.isEmpty ? nil : .init(total: steps.count, steps: steps))
    }
    func send(_ status: ChatSend.Status = .sending, turn: String? = "t1", ago: TimeInterval = 5) -> ChatSend {
        ChatSend(text: "go", date: now.addingTimeInterval(-ago), answersTurn: turn, status: status)
    }
    /// The same send as the chat shows it once the agent has it.
    func read(_ s: ChatSend) -> ChatSend { var c = s; c.status = .read(agent: "Claude"); return c }
    let previous = RememberedMessage(text: "Earlier answer", atISO: "2026-01-01T10:00:00.000Z", turnId: "t1")
    func tool(_ text: String) -> PhoneSnapshot.Step { .init(kind: "tool", text: text) }

    func testNeverEmptyWhileWorking() {
        let rows = ChatTimeline.rows(session: session("working", turn: "t2"), remembered: nil, sends: [], now: now)
        XCTAssertEqual(rows, [.working(label: "Starting…")])
    }


    func testSendShowsBubbleAndStartingBeforeTheSnapshotCatchesUp() {
        // The Mac has not reported `working` yet: the session still looks finished with the old turn.
        let s = send()
        let rows = ChatTimeline.rows(session: session("finished", message: "Earlier answer"), remembered: previous, sends: [s], now: now)
        XCTAssertEqual(rows, [.agent(text: "Earlier answer", atISO: previous.atISO, muted: true), .sent(s), .working(label: "Starting…")])
    }

    func testLiveStepAndWorkingFromConductorItself() {
        let steps = [tool("Read src/a.ts"), tool("Run npm test -- a")]
        let rows = ChatTimeline.rows(session: session("working", turn: "t2", steps: steps), remembered: previous, sends: [], now: now)
        XCTAssertEqual(rows, [.agent(text: "Earlier answer", atISO: previous.atISO, muted: true),
                              .working(label: "Running tests…", steps: steps.map { TurnStep(kind: $0.kind, text: $0.text) })])
        XCTAssertEqual(ChatTimeline.workingLabel([tool("Read src/a.ts")]), "Reading code…")
        XCTAssertEqual(ChatTimeline.workingLabel([.init(kind: "thinking", text: "hm")]), "Thinking…")
        // A step Squeak does not phrase reads as its own label, not a bare "Working…".
        XCTAssertEqual(ChatTimeline.workingLabel([tool("Frobnicate")]), "Frobnicate…")
        XCTAssertEqual(ChatTimeline.workingLabel([]), "Starting…")
    }

    func testReplyReplacesTheWorkingRowAndTheBubbleStaysOnce() {
        let s = send(.sent)
        let rows = ChatTimeline.rows(session: session("finished", turn: "t2", message: "New answer", ago: 1), remembered: previous, sends: [s], now: now)
        // The send answered t1, so it sits before t2's reply; no working row, no duplicate, no empty.
        XCTAssertEqual(rows, [.sent(read(s)), .agent(text: "New answer", atISO: iso(1), muted: false)])
    }

    func testStillWorkingKeepsBubbleAfterThePreviousMessage() {
        let s = send(.sent)
        let rows = ChatTimeline.rows(session: session("working", turn: "t2"), remembered: previous, sends: [s], now: now)
        // Sent to a resting chat that is working now: the agent took it.
        XCTAssertEqual(rows, [.agent(text: "Earlier answer", atISO: previous.atISO, muted: true), .sent(read(s)), .working(label: "Starting…")])
    }

    func testRefusedSendShowsItsReasonAndNoWorkingRow() {
        let s = send(.refused("Waiting inside Conductor."))
        let rows = ChatTimeline.rows(session: session("finished", message: "Earlier answer"), remembered: previous, sends: [s], now: now)
        XCTAssertEqual(rows, [.agent(text: "Earlier answer", atISO: iso(600), muted: false), .sent(s)])
    }



    func testNeedsYouIsNeverWorking() {
        let rows = ChatTimeline.rows(session: session("awaiting_input", message: "Which one?"), remembered: previous, sends: [send(.sent)], now: now)
        XCTAssertFalse(rows.contains { if case .working = $0 { true } else { false } })
    }


    func testTwoSendsWhileWorkingKeepBothBubblesInOrderThenOneWorkingRow() {
        let a = send(.sent, ago: 120), b = send(.sending, ago: 5)
        let rows = ChatTimeline.rows(session: session("working", turn: "t2"), remembered: previous, sends: [a, b], now: now)
        XCTAssertEqual(rows, [.agent(text: "Earlier answer", atISO: previous.atISO, muted: true), .sent(read(a)), .sent(b), .working(label: "Starting…")])
    }

    func result(_ json: String) throws -> CommandResult { try JSONDecoder().decode(CommandResult.self, from: Data(json.utf8)) }




    func testNotConfirmedBehindATurnStaysABubbleNotAQueueCard() {
        var s = ChatSend(text: "go", date: now.addingTimeInterval(-5), answersTurn: "t1", status: .notConfirmed, queuedBehindTurn: true)
        s.seenInQueue = false
        let working = session("working", turn: "t1")
        XCTAssertTrue(ChatQueue.cards(session: working, live: nil, sends: [s], now: now).isEmpty)
        // Conductor's own queue listing it proves it arrived: it is a queue card again.
        let live = LiveTurn(key: "k", working: true, total: 0, steps: [],
                            queue: [.init(id: s.messageId, text: "go", mode: "queue", position: 0)])
        XCTAssertEqual(ChatQueue.cards(session: working, live: live, sends: [s], now: now).map(\.id), [s.messageId])
    }

    func testNotConfirmedBecomesSentWhenTheChatHistoryShowsIt() {
        let s = send(.notConfirmed, ago: 120)
        let history = [LiveTurn.HistoryEntry(role: "user", text: "go", at: iso(100))]
        let rows = ChatTimeline.rows(session: session("working", turn: "t2"), remembered: previous, sends: [s], cachedHistory: history, now: now)
        var proven = s; proven.status = .sent
        XCTAssertFalse(rows.contains(.sent(s)))
        XCTAssertTrue(rows.contains { if case .sent(let shown) = $0 { shown.id == s.id && !shown.status.failed } else { false } })
        _ = proven
        // The same words from before it was sent prove nothing.
        let older = [LiveTurn.HistoryEntry(role: "user", text: "go", at: iso(3000))]
        XCTAssertFalse(ChatTimeline.arrived(s, in: older))
        XCTAssertTrue(ChatTimeline.arrived(s, in: history))
    }




    /* ---------- queue and steer ---------- */

    func queuedSend(_ status: ChatSend.Status = .queued(agent: "Claude", steerUnavailable: false), id: String = "m1", ago: TimeInterval = 5, seen: Bool = false) -> ChatSend {
        var s = ChatSend(text: "Then add tests", date: now.addingTimeInterval(-ago), answersTurn: "t1", status: status,
                         messageId: id, mode: .queue, queuedBehindTurn: true)
        s.seenInQueue = seen
        return s
    }
    func liveTurn(working: Bool = true, steps: [LiveTurn.Step] = [], queue: [LiveTurn.QueuedMessage]? = nil) -> LiveTurn {
        LiveTurn(key: "k", working: working, total: steps.count, steps: steps, queue: queue)
    }

    func testAQueuedMessageIsACardNotAChatRow() {
        let q = queuedSend()
        let working = session("working", turn: "t1")
        let live = liveTurn(queue: [.init(id: "m1", text: "Then add tests")])
        let rows = ChatTimeline.rows(session: working, remembered: previous, sends: [q], live: live, now: now)
        XCTAssertFalse(rows.contains { if case .sent = $0 { true } else { false } })
        let cards = ChatQueue.cards(session: working, live: live, sends: [q], now: now)
        XCTAssertEqual(cards, [.init(id: "m1", text: "Then add tests", pending: false, actionable: true)])
    }



    func testLeavingConductorsQueueMovesItIntoTheChat() {
        let q = queuedSend(seen: true)
        let live = liveTurn(queue: [])
        let rows = ChatTimeline.rows(session: session("working", turn: "t2"), remembered: previous, sends: [q], live: live, now: now)
        XCTAssertTrue(rows.contains { if case .sent(let s) = $0 { s.id == q.id } else { false } })
        XCTAssertTrue(ChatQueue.cards(session: session("working", turn: "t2"), live: live, sends: [q], now: now).isEmpty)
    }



    func testASteerLandsInsideTheTurnAndFoldsWhatCameBefore() {
        let steer = ChatSend(text: "Keep the fallback", date: now.addingTimeInterval(-30), answersTurn: "t1", status: .steered, mode: .steer)
        let live = liveTurn(steps: [.init(kind: "tool", text: "Read a.ts"), .init(kind: "you", text: "Keep the fallback"),
                                    .init(kind: "tool", text: "Edit a.ts")])
        let rows = ChatTimeline.rows(session: session("working", turn: "t1"), remembered: previous, sends: [steer], live: live, now: now)
        XCTAssertEqual(rows, [
            .agent(text: "Earlier answer", atISO: previous.atISO, muted: true),
            .folded(id: "part-0", steps: [TurnStep(kind: "tool", text: "Read a.ts")]),
            .steer(id: steer.id.uuidString, text: "Keep the fallback", line: ChatSend.Status.read(agent: "Claude").steerLine(at: steer.date)),
            .working(label: "Editing a file…", steps: [TurnStep(kind: "tool", text: "Edit a.ts")]),
        ])
    }


    func testASteerTypedOnTheMacStillShowsWhereItLanded() {
        let live = liveTurn(steps: [.init(kind: "you", text: "From the Mac"), .init(kind: "tool", text: "Edit a.ts")])
        let rows = ChatTimeline.rows(session: session("working", turn: "t1"), remembered: nil, sends: [], live: live, now: now)
        XCTAssertEqual(rows.first, .steer(id: "you-0", text: "From the Mac", line: "Steered · Read by Claude"))
    }


    func testAFinishedTurnFoldsItsStepsAboveTheReply() {
        let live = liveTurn(working: false, steps: [.init(kind: "tool", text: "Run tests"), .init(kind: "you", text: "x")])
        let rows = ChatTimeline.rows(session: session("finished", turn: "t2", message: "Done", ago: 1), remembered: previous, sends: [], live: live, now: now)
        XCTAssertEqual(rows, [.folded(id: "worked", steps: [TurnStep(kind: "tool", text: "Run tests")]), .agent(text: "Done", atISO: iso(1), muted: false)])
    }
    /* ---------- read receipts ---------- */





    /* ---------- history ---------- */


    func testAnEmptyLiveHistoryDoesNotEraseTheCachedOne() {
        var live = liveTurn(working: false)
        live.history = []
        let cached = [LiveTurn.HistoryEntry(role: "user", text: "Cached question", at: iso(900)),
                      LiveTurn.HistoryEntry(role: "assistant", text: "Cached answer", at: iso(800))]
        let rows = ChatTimeline.rows(session: session("finished", turn: "t2", message: "New answer", ago: 1), remembered: previous, sends: [], live: live, cachedHistory: cached, now: now)
        let earlier = rows.compactMap { row -> String? in if case .history(_, _, let text, _) = row { text } else { nil } }
        XCTAssertEqual(earlier, ["Cached question", "Cached answer"])
        XCTAssertNil(ChatTimeline.firstNonEmpty(nil, []))
    }



    /* ---------- order ---------- */

    func shape(_ rows: [ChatTimeline.Row]) -> [String] {
        rows.map { row in
            switch row {
            case .history(_, let fromUser, let text, _): "\(fromUser ? "you" : "agent")·h: \(text)"
            case .sent(let s): "sent: \(s.text)"
            case .agent(let text, _, let muted): "agent\(muted ? "·muted" : ""): \(text)"
            case .worked(_, let n, _): "worked \(n)"
            case .folded: "folded"
            case .steer(_, let text, _): "steer: \(text)"
            case .working: "working"
            case .empty: "empty"
            }
        }
    }


    func testHistoryKeepsTheSameIdsWhenTheWindowSlides() {
        let a = LiveTurn.HistoryEntry(role: "user", text: "alpha", at: iso(500))
        let b = LiveTurn.HistoryEntry(role: "assistant", text: "beta", at: iso(400))
        let c = LiveTurn.HistoryEntry(role: "user", text: "gamma", at: iso(300))
        let first = ChatTimeline.merged([a, b, c], tail: [], steerTexts: [], isWorking: false).map(\.id)
        let slid = ChatTimeline.merged([b, c], tail: [], steerTexts: [], isWorking: false).map(\.id)
        XCTAssertEqual(Array(first.suffix(2)), slid)
    }

    func testTheAgentsNotesAfterTheNewestMessageAreNotShownAsMessagesWhileItWorks() {
        let history: [LiveTurn.HistoryEntry] = [
            .init(role: "user", text: "do it"),
            .init(role: "assistant", text: "Looking into it"),
        ]
        let rows = ChatTimeline.merged(history, tail: [], steerTexts: [], isWorking: true)
        XCTAssertEqual(shape(rows), ["you·h: do it"])
    }

    func testAClippedFeedStillShowsTheWorkBeforeASteer() {
        let steered = ChatSend(text: "also this", date: now.addingTimeInterval(-10), answersTurn: "t1", status: .steered, mode: .steer)
        let steps = (0..<5).map { TurnStep(kind: "tool", text: "step \($0)") }
        let rows = ChatTimeline.turn(steps: steps, steers: [steered], truncated: true, total: 80)
        XCTAssertEqual(shape(rows).first, "worked 75")
    }

    // MARK: steps stay put while a steer waits to be read

    func steerSend(ago: TimeInterval = 10) -> ChatSend {
        ChatSend(text: "Use the timer", date: now.addingTimeInterval(-ago), answersTurn: "t1", status: .steered, mode: .steer)
    }



    func testStepsWithoutStampsStayVisibleUnderAnUnmatchedSteer() {
        let steer = steerSend()
        let live = liveTurn(steps: [.init(kind: "tool", text: "Edit a.ts")])
        let rows = ChatTimeline.rows(session: session("working", turn: "t1"), remembered: nil, sends: [steer], live: live, now: now)
        XCTAssertEqual(rows.last, .working(label: "Editing a file…", steps: [TurnStep(kind: "tool", text: "Edit a.ts")]))
    }

    func testOneTickOfRestDoesNotDropASteer() {
        let steer = steerSend()
        let resting = session("finished", turn: "t2", message: "Done", ago: 1)
        let held = ChatTimeline.rows(session: resting, remembered: previous, sends: [steer], now: now, idleFor: 0.5)
        XCTAssertTrue(held.contains { if case .steer = $0 { true } else { false } })
        XCTAssertTrue(held.contains { if case .working = $0 { true } else { false } })
    }


    func testAnEmptyLiveTickHoldsTheLastSteps() {
        let held = [LiveTurn.Step(kind: "tool", text: "Edit a.ts")]
        let blink = liveTurn(working: false, steps: [])
        let snap = session("working", turn: "t1", steps: [tool("Read z.ts")])
        XCTAssertEqual(ChatTimeline.turnSteps(session: snap, live: blink, held: held), [TurnStep(kind: "tool", text: "Edit a.ts")])
        XCTAssertEqual(ChatTimeline.turnSteps(session: snap, live: blink), [TurnStep(kind: "tool", text: "Read z.ts")])
    }

    // MARK: a steer the chat has moved past is history, not the bottom row

    func hist(_ role: String, _ text: String, at ago: TimeInterval) -> LiveTurn.HistoryEntry {
        .init(role: role, text: text, at: iso(ago))
    }
    func isSteerOrSent(_ r: ChatTimeline.Row, _ text: String) -> Bool {
        switch r {
        case .steer(_, let t, _): t == text
        case .sent(let s): s.text == text
        default: false
        }
    }

    /// The owner's repro: a steer at T, the agent speaking from T+5m to T+30m, a normal message at T+33m, still working.
    func testAStaleSteerTakesItsPlaceInHistoryWhileTheChatKeepsWorking() {
        let t: TimeInterval = 3600
        let steer = ChatSend(text: "Use the timer", date: now.addingTimeInterval(-t), answersTurn: "t1", status: .steered, mode: .steer)
        let history = [hist("user", "Start", at: t + 600), hist("assistant", "First", at: t - 300), hist("assistant", "Second", at: t - 1800),
                       hist("user", "A", at: t - 1980), hist("assistant", "Third", at: 60)]
        let live = LiveTurn(key: "k", working: true, total: 1, steps: [.init(kind: "tool", text: "Edit a.ts", at: iso(5))], history: history)
        let rows = ChatTimeline.rows(session: session("working", turn: "t9"), remembered: nil, sends: [steer], live: live, now: now)
        let at = rows.firstIndex { isSteerOrSent($0, "Use the timer") }
        XCTAssertNotNil(at)
        // Before the agent's later messages, never at the bottom.
        let first = rows.firstIndex { if case .history(_, _, "First", _) = $0 { true } else { false } }
        XCTAssertNotNil(first)
        XCTAssertTrue(at! < first!)
        guard case .working(let label, _) = rows.last else { return XCTFail("last row is not the working row") }
        XCTAssertEqual(label, "Editing a file…")
        XCTAssertFalse(rows.contains { if case .steer = $0 { true } else { false } })
    }



    func testAFollowUpMessageOfThisPhoneSupersedesAnEarlierSteer() {
        let steer = steerSend(ago: 300)
        let next = ChatSend(text: "Next question", date: now.addingTimeInterval(-100), answersTurn: "t1", status: .sent)
        let rows = ChatTimeline.rows(session: session("working", turn: "t2"), remembered: nil, sends: [steer, next], live: liveTurn(steps: [.init(kind: "tool", text: "Read a.ts")]), now: now)
        XCTAssertFalse(rows.contains { if case .steer = $0 { true } else { false } })
    }


    func testARestoredOutboxSteerSettlesAgainstTheHistory() {
        // After a relaunch the steer comes back from disk with no live steps: the history alone places it.
        let steer = ChatSend(text: "Use the timer", date: now.addingTimeInterval(-3000), answersTurn: "t1", status: .sending, mode: .steer)
        let history = [hist("user", "Start", at: 3600), hist("assistant", "Answer", at: 1000)]
        let rows = ChatTimeline.rows(session: session("working", turn: "t3"), remembered: nil, sends: [steer], cachedHistory: history, now: now)
        guard case .working(let label, _) = rows.last else { return XCTFail("no working row") }
        XCTAssertNotEqual(label, "Reading your message…")
        XCTAssertFalse(rows.contains { if case .steer = $0 { true } else { false } })
    }


}
