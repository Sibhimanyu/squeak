import XCTest
@testable import SqueakMacCore

/// A chat shows Working only while Claude itself works. While only a duckling works (Claude waits on a foreground one,
/// or its turn ended and ducklings remain) the ducklings bar shows the work and the chat reads as ready with ducklings
/// at work. The fixtures are two real chats of the owner's, captured from the session host (titles and step labels only).
final class DucklingOnlyTests: XCTestCase {
    private func fixture(_ name: String) throws -> Data {
        let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "native"))
        return try Data(contentsOf: url)
    }

    private func load(_ name: String) throws -> (host: HostSession, timeline: TurnTimeline, events: [TimelineEvent]) {
        let row = try JSONDecoder().decode(NativeSession.self, from: try fixture("\(name)-session"))
        let page = try JSONDecoder().decode(TimelinePage.self, from: try fixture("\(name)-timeline"))
        var t = TurnTimeline()
        t.load(page.events, hasEarlier: page.hasEarlier)
        // These chats were captured while working (a duckling runs): the daemon's word for them is `working`.
        var host = NativeAdapter.map(row, overlay: nil).saying(.workingNow)
        host.hostDucklingsOnly = name == "duckling-only-foreground"  // the host's tracker says Claude waits on a foreground duckling
        return (host, t, page.events)
    }

    private let now = Log.t0.addingTimeInterval(10_000)
    private func surface(_ t: TurnTimeline, _ host: HostSession) -> DucklingSurface {
        DucklingSurface.make(timeline: t, host: host, agent: "Claude", model: "Opus 5.5", now: now)
    }

    // MARK: The real chat that waits on a foreground duckling

    func testForegroundDucklingChatShowsNoWorkingRowAndAStopOnTheBar() throws {
        let (host, t, _) = try load("duckling-only-foreground")
        XCTAssertEqual(host.state, .working)
        XCTAssertEqual(host.ducklings?.running, 1)
        let s = surface(t, host)
        XCTAssertEqual(s.activity, .ducklingsOnly(turnOpen: true))
        XCTAssertFalse(s.showsRunningRow, "no Working line, glyph or timer for the turn")
        XCTAssertNil(s.dock.line)
        XCTAssertFalse(s.stopInComposer, "no big stop button in the composer")
        XCTAssertTrue(s.stopOnBar, "a quiet Stop on the ducklings bar")
        XCTAssertEqual(s.dock.readyLine, "1 duckling working")
        XCTAssertEqual(DucklingWords.barText(host.ducklings, now: now), "1 duckling working")
        // The sidebar, dashboard and tab mark is the still ducklings mark; the section is working for the board.
        XCTAssertTrue(s.markIsStill)
        XCTAssertEqual(SessionGrouping.kind(of: s.session, now: now), .working)
        // The composer stays usable and queues or steers, because Claude is mid-turn.
        XCTAssertTrue(s.queuesAndSteers)
        XCTAssertEqual(s.placeholder, "Message — Claude reads it when the duckling reports back")
        XCTAssertEqual(ComposerPrompt.button(phase: .working, hasContent: false, canStop: s.stopInComposer), .disabled)
        // The duckling's step is still a row of the turn, running.
        let step = try XCTUnwrap(t.current?.steps.first { $0.id == "toolu_0124EKrK6HG87M5KHHeu3A17" })
        XCTAssertEqual(step.status, .running)
        XCTAssertEqual(step.label, "Start Fix meeting UI polish items")
    }

    func testTheWorkingStateReturnsWhenTheDucklingReportsAndClaudeThinksWithoutAnyRowMoving() throws {
        var (host, t, events) = try load("duckling-only-foreground")
        let before = t.current!.steps.map(\.id)
        var seq = events.last!.seq
        func next() -> Int { seq += 1; return seq }
        // The duckling's tool result arrives: nothing runs for a moment, which is Claude's to do.
        t.apply(Log.step(next(), "t317648", "toolu_0124EKrK6HG87M5KHHeu3A17", .tool, "Start Fix meeting UI polish items", .done))
        host.ducklings = DucklingSet(running: 0, items: [Duckling(id: "toolu_0124EKrK6HG87M5KHHeu3A17", title: "Fix", status: .done)])
        host.hostDucklingsOnly = false  // the host's word once the duckling reported: Claude's own turn again
        var s = surface(t, host)
        XCTAssertEqual(s.activity, .claude)
        XCTAssertTrue(s.showsRunningRow)
        // Then Claude thinks.
        t.apply(Log.step(next(), "t317648", "msg_new:0", .thinking, "Thinking…", .running))
        s = surface(t, host)
        XCTAssertEqual(s.activity, .claude)
        XCTAssertTrue(s.showsRunningRow && s.stopInComposer && !s.stopOnBar)
        XCTAssertEqual(s.placeholder, "Steer Claude — it reads this at its next step")
        // Rows only grew, in the same order: the duckling's row did not vanish or move.
        let after = t.current!.steps.map(\.id)
        XCTAssertEqual(Array(after.prefix(before.count)), before)
        XCTAssertEqual(after.count, before.count + 1)
        XCTAssertEqual(t.current!.steps.first { $0.id == "toolu_0124EKrK6HG87M5KHHeu3A17" }?.status, .done)
    }

    func testTheTurnEndingWithTheDucklingStillRunningIsReadyWithTheBar() throws {
        var (host, t, events) = try load("duckling-only-foreground")
        t.apply(Log.end(events.last!.seq + 1, "t317648"))
        host.state = .finished  // the host's own word once its turn ended
        let s = surface(t, host)
        XCTAssertEqual(s.activity, .ducklingsOnly(turnOpen: false))
        XCTAssertFalse(s.showsRunningRow)
        XCTAssertFalse(s.stopInComposer)
        XCTAssertFalse(s.stopOnBar, "a background duckling after the turn has no stop")
        XCTAssertTrue(s.markIsStill)
        XCTAssertEqual(s.dock.readyLine, "Ready · 1 duckling running")
    }

    // MARK: The second chat, as it really was

    func testASecondChatRunningACommandIsClaudeWorkingEvenWithDucklings() throws {
        let (host, t, events) = try load("duckling-only-bash-wait")
        // Its running step is a Bash `until grep …` poll, not a duckling: Claude is running a tool.
        XCTAssertEqual(host.ducklings?.running, 1)
        XCTAssertEqual(surface(t, host).activity, .claude)
        XCTAssertTrue(surface(t, host).showsRunningRow)
        // When the poll ends and the turn with it, the duckling alone remains.
        var t2 = t
        var h2 = host
        t2.apply(Log.step(events.last!.seq + 1, "a317802", "toolu_01W7GKUdCnx5dQQQzzzitEHJ", .tool, "Wait for splash agent's build result", .done))
        t2.apply(Log.end(events.last!.seq + 2, "a317802"))
        h2.state = .finished
        let s = surface(t2, h2)
        XCTAssertEqual(s.activity, .ducklingsOnly(turnOpen: false))
        XCTAssertFalse(s.showsRunningRow)
        XCTAssertTrue(s.markIsStill)
    }

    // MARK: Every list reads the one definition

    func testEveryListReadsTheHostFlagForAChatItDoesNotHaveOpen() throws {
        var (host, _, _) = try load("duckling-only-foreground")
        host.hostDucklingsOnly = true
        let out = ClaudeActivity.apply([host])[0]
        XCTAssertEqual(out.state, .finished)
        XCTAssertEqual(out.turnOpen, true)
        XCTAssertTrue(ChatMark.of(out, unread: true)?.quiet == true, "still, even when unread")
        XCTAssertEqual(SessionGrouping.kind(of: out, now: now), .working)
        // Without the flag (an older host) the chat is working, as before.
        host.hostDucklingsOnly = nil
        XCTAssertEqual(ClaudeActivity.apply([host])[0].state, .working)
        // A chat that is not Squeak's is untouched.
        var other = host
        other.hostDucklingsOnly = true
        other.key = SessionKey(provider: "conductor", workspaceId: nil, hostSessionId: "x")
        XCTAssertEqual(ClaudeActivity.apply([other])[0].state, .working)
    }

    func testBlockedAndErroredChatsAreNeverReadAsDucklingsOnly() throws {
        var (host, _, _) = try load("duckling-only-foreground")
        host.state = .blocked
        host.chatStatus = .needs(.question)
        XCTAssertEqual(ClaudeActivity.apply(to: host, activity: ClaudeActivity.of(host)).state, .blocked)
    }

    // MARK: Every combination of the host's words

    func testTheSurfaceFollowsTheHostsWordsForEveryCombination() throws {
        let (base, t, _) = try load("duckling-only-foreground")
        for working in [false, true] {
            for finishedState in [false, true] {
                for onlyDucklings in [false, true] {
                    for running in [0, 2] {
                        var host = base
                        host.state = finishedState ? .finished : .working
                        host.chatStatus = working ? .workingNow : .quiet
                        host.hostDucklingsOnly = onlyDucklings
                        host.ducklings = DucklingSet(running: running, items: [])
                        let expected: ClaudeActivity
                        if !working { expected = .none }
                        else if finishedState { expected = .ducklingsOnly(turnOpen: false) }
                        else { expected = onlyDucklings ? .ducklingsOnly(turnOpen: true) : .claude }
                        let screen = DucklingSurface.make(timeline: t, host: host, now: Log.t0.addingTimeInterval(1000))
                        let tag = "working=\(working) finished=\(finishedState) only=\(onlyDucklings) running=\(running)"
                        XCTAssertEqual(screen.activity, expected, tag)
                        XCTAssertEqual(screen.stopOnBar, expected.turnOpen, tag)
                    }
                }
            }
        }
    }
}
