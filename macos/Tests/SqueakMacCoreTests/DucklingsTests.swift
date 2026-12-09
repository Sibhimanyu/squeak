import Foundation
import Testing
@testable import SqueakMacCore

struct DucklingsTests {
    @Test func decodesOptionallyAndLeniently() throws {
        let json = #"""
        {"id":"s1","ducklings":{"running":1,"items":[
          {"id":"t1","kind":"agent","title":"Scan","model":"Sonnet 5.5","status":"running","startedAt":"2026-11-12T10:00:00Z"},
          {"id":"t2","kind":"shell","title":"npm test","status":"done","startedAt":"2026-11-12T10:00:00Z","endedAt":"2026-11-12T10:01:30Z","summary":"ok"},
          {"title":"no id"}]}}
        """#
        let s = try JSONDecoder().decode(NativeSession.self, from: Data(json.utf8))
        #expect(s.ducklings?.running == 1 && s.ducklings?.items.count == 2)
        #expect(s.ducklings?.items[1].elapsed() == "1m" && s.ducklings?.items[1].kind == .shell)
        let old = try JSONDecoder().decode(NativeSession.self, from: Data(#"{"id":"s1"}"#.utf8))
        #expect(old.ducklings == nil)
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(#"{"ducklingsRunning":3}"#.utf8))
        #expect(state.ducklingsRunning == 3)
        #expect(try JSONDecoder().decode(DaemonState.self, from: Data("{}".utf8)).ducklingsRunning == nil)
        let d = try JSONDecoder().decode(DaemonSession.self, from: Data(#"{"key":"k","chatStatus":{"working":false,"busy":false,"recent":true},"ducklings":{"running":2,"items":[]}}"#.utf8))
        #expect(NativeAdapter.started(NativeSession(id: "x", ducklings: d.ducklings)).ducklings?.running == 2)
    }

    /// Live 2026-11-24: one subagent sent two follow-up messages used to arrive as three running entries; the host now keeps one.
    @Test func oneSubagentWithFollowUpsIsOneChipAndOneRunning() throws {
        let json = #"""
        {"id":"s1","ducklings":{"running":1,"items":[
          {"id":"toolu_011Q","kind":"agent","title":"Rebuild popup panel natively, verified","model":"Opus","status":"running","startedAt":"2026-11-24T07:05:20.903Z"}]}}
        """#
        let s = try JSONDecoder().decode(NativeSession.self, from: Data(json.utf8))
        #expect(s.ducklings?.items.count == 1 && s.ducklings?.running == 1)
        #expect(DucklingWords.readyLine(running: s.ducklings?.running ?? 0) == "Ready · 1 duckling running")
    }

    @Test func helpersNeverHoldTheDockOpenOnAHostThatReportsThem() {
        func dock(_ set: DucklingSet?, bg: Int) -> ChatDock.Resolved {
            ChatDock.resolve(
                drawnState: .idle, messages: [], awaitingApproval: false, backgroundCount: bg, backgroundWaiting: false,
                hostStatus: "idle", hostBackgroundCount: bg, optimistic: false, hostOwnsState: true, hasStopRoute: true,
                activity: [], model: nil, ducklings: set)
        }
        #expect(!dock(DucklingSet(running: 2), bg: 2).showsRow && dock(DucklingSet(running: 2), bg: 2).readyLine == "Ready · 2 ducklings running")
        #expect(dock(nil, bg: 2).showsRow && dock(nil, bg: 2).readyLine == nil)
    }

    @Test func helpersDoNotMakeAReadyChatWorkingOnTheMac() throws {
        // The fleet holds the finish push while helpers run; on the Mac the turn is over, so there is no Working row,
        // no Stop and no steer, and the ducklings draw the quiet mark and the bar.
        let held = try JSONDecoder().decode(NativeSession.self, from: Data(#"{"id":"s1","status":"idle","helpersWorking":true,"lastTurnEndedAt":"2026-11-12T07:31:26.000Z"}"#.utf8))
        let mapped = NativeAdapter.started(held)
        #expect(mapped.state == .finished)
        let ready = NativeSession(id: "s2", status: "idle", lastTurnEndedAt: Date(), ducklings: DucklingSet(running: 1), helpersWorking: true, chatStatus: .workingNow)
        let session = NativeAdapter.started(ready)
        #expect(session.state == .finished)
        #expect(ChatMark.of(session, unread: false) == ChatMark(.working, quiet: true))
        #expect(SessionGrouping.kind(of: session, now: Date()) == .working)
        let dock = ChatDock.resolve(
            drawnState: session.state, messages: [], awaitingApproval: false, backgroundCount: 0, backgroundWaiting: false,
            hostStatus: "idle", hostBackgroundCount: nil, optimistic: false, hostOwnsState: true, hasStopRoute: true,
            activity: [], model: nil, ducklings: DucklingSet(running: 1))
        #expect(!dock.working && !dock.showsRow && !dock.canStop)
        #expect(dock.readyLine != nil)
    }
}
