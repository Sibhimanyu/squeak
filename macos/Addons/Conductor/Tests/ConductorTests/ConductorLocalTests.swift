import Foundation
import SQLite3
import Testing
@testable import Conductor
@testable import SqueakMacCore

private let NOW = ConductorTime.date("2026-10-18T10:00:00.000Z")!

private func iso(minutesAgo: Double) -> String {
    ISO8601DateFormatter().string(from: NOW.addingTimeInterval(-minutesAgo * 60))
}

private let resultRow = #"{"type":"result","subtype":"success","is_error":false}"#

struct ConductorTimeTests {
    @Test func naiveTimestampsAreUtc() {
        #expect(ConductorTime.toIso("2026-09-22 04:11:37") == "2026-09-22T04:11:37Z")
        #expect(ConductorTime.toIso("2026-09-22T03:01:12.257Z") == "2026-09-22T03:01:12.257Z")
        #expect(ConductorTime.toIso(nil) == nil)
        #expect(ConductorTime.date("2026-09-22 04:11:37") == ConductorTime.date("2026-09-22T04:11:37Z"))
        #expect(ConductorTime.date("2026-09-22T03:01:12.257Z") != nil)
        #expect(ConductorTime.date("2026-09-22T09:00:00+05:30") == ConductorTime.date("2026-09-22T03:30:00Z"))
    }
}

struct ConductorDatabaseTests {
    @Test func readOnlyHandleRefusesWrites() throws {
        let f = try ConductorFixture()
        try f.addSession("s1")
        #expect(throws: ConductorDatabaseError.self) {
            try f.database.query("INSERT INTO sessions (id, workspace_id) VALUES ('x', 'w1')")
        }
        #expect(throws: ConductorDatabaseError.self) { try f.database.query("DELETE FROM sessions") }
        #expect(throws: ConductorDatabaseError.self) { try f.database.query("DROP TABLE sessions") }
        #expect(try f.database.query("SELECT id FROM sessions").count == 1)
    }

    @Test func missingDatabaseThrowsMissing() {
        let db = ConductorDatabase(path: "/nonexistent/conductor.db")
        #expect(throws: ConductorDatabaseError.missing("/nonexistent/conductor.db")) { try db.query("SELECT 1") }
    }


}

struct ConductorRegistryTests {
    @Test func ordersByRealRecencyAcrossBothSpellings() throws {
        let f = try ConductorFixture()
        // Naive 04:11:37 UTC is newer than ISO 03:01:12 even though ' ' sorts before 'T' as a string.
        try f.addSession("iso", updatedAt: "2026-09-22T03:01:12.257Z")
        try f.addSession("naive", updatedAt: "2026-09-22 04:11:37")
        try f.addSession("oldest", updatedAt: "2026-09-21T23:00:00.000Z")
        let rows = try ConductorRegistry(database: f.database).listFleetSessions(limit: 10)
        #expect(rows.map(\.id) == ["naive", "iso", "oldest"])
        #expect(rows[0].updatedAt == "2026-09-22T04:11:37Z")
    }


    @Test func turnEndRowsOutcomeAndTime() throws {
        let f = try ConductorFixture()
        try f.addSession("ok", lastUser: "2026-10-18T09:00:00.000Z")
        try f.addMessage("ok", role: "assistant", content: resultRow, sentAt: "2026-10-18 09:01:00")
        try f.addMessage("ok", role: "assistant", content: ConductorFixture.envelope([ConductorFixture.text("later prose")]), sentAt: "2026-10-18T09:02:00.000Z")
        try f.addSession("abort", lastUser: "2026-10-18T09:00:00.000Z")
        try f.addMessage("abort", role: "assistant", content: #"{"type":"error","content":"aborted by user"}"#, sentAt: "2026-10-18T09:01:00.000Z")
        try f.addSession("fail", lastUser: "2026-10-18T09:00:00.000Z")
        try f.addMessage("fail", role: "assistant", content: #"{"type":"error","content":"OpenCode 2 required"}"#, sentAt: "2026-10-18T09:01:00.000Z")
        try f.addSession("iserr", lastUser: "2026-10-18T09:00:00.000Z")
        try f.addMessage("iserr", role: "assistant", content: #"{"type":"result","is_error":1}"#, sentAt: "2026-10-18T09:01:00.000Z")
        try f.addSession("none", lastUser: "2026-10-18T09:00:00.000Z")
        let rows = Dictionary(uniqueKeysWithValues: try ConductorRegistry(database: f.database).listFleetSessions(limit: 10).map { ($0.id, $0) })
        #expect(rows["ok"]?.lastTurnOutcome == .success)
        #expect(rows["ok"]?.lastTurnEndedAt == "2026-10-18T09:01:00Z")
        #expect(rows["abort"]?.lastTurnOutcome == .aborted)
        #expect(rows["fail"]?.lastTurnOutcome == .failed)
        #expect(rows["iserr"]?.lastTurnOutcome == .failed)
        #expect(rows["none"]?.lastTurnEndedAt == nil)
        #expect(rows["none"]?.lastTurnOutcome == nil)
    }

}

struct ConductorStatusTests {
    private func row(
        status: String = "idle", lastUser: String? = iso(minutesAgo: 5), ended: String? = iso(minutesAgo: 4),
        outcome: ConductorSessionRow.TurnOutcome? = .success, hidden: Bool = false
    ) -> ConductorSessionRow {
        ConductorSessionRow(
            id: "s", workspaceId: "w", status: status, updatedAt: iso(minutesAgo: 1), lastUserMessageAt: lastUser,
            lastTurnEndedAt: ended, lastTurnOutcome: outcome, isHidden: hidden)
    }
    private func state(_ r: ConductorSessionRow) -> SessionState { ConductorStatus.state(of: r, now: NOW) }

    @Test func finishedOnlyWithTurnEndRow() {
        #expect(state(row()) == .finished)
        #expect(state(row(ended: nil, outcome: nil)) == .idle)
    }


    @Test func workingAndBlockedStatuses() {
        #expect(state(row(status: "working")) == .working)
        #expect(state(row(status: "cancelling")) == .working)
        #expect(state(row(status: "waiting")) == .working)
        #expect(state(row(status: "needs_user_input")) == .blocked)
        #expect(state(row(status: "needs_plan_response")) == .blocked)
        #expect(state(row(status: "error")) == .error)
    }


    @Test func messageAfterLastTurnEndIsIdle() {
        #expect(state(row(lastUser: iso(minutesAgo: 1), ended: iso(minutesAgo: 30))) == .idle)
    }


    @Test func retiredWhenHiddenArchivedOrDone() {
        #expect(ConductorStatus.isRetired(row(hidden: true)))
        var r = row(); r.workspaceState = "Archived"
        #expect(ConductorStatus.isRetired(r))
        r = row(); r.manualStatus = "done"
        #expect(ConductorStatus.isRetired(r))
        r = row(); r.derivedStatus = "done"
        #expect(ConductorStatus.isRetired(r))
        #expect(!ConductorStatus.isRetired(row()))
    }

}

struct ConductorTextTests {
    @Test func transcriptKeepsUserTextAndProseOnly() throws {
        let f = try ConductorFixture()
        try f.addSession("s")
        let env = ConductorFixture.envelope
        let t = ConductorFixture.text
        try f.addMessage("s", role: "user", content: "fix the bug", sentAt: "2026-10-18T09:00:00.000Z", turn: "t1", id: "u1")
        try f.addMessage("s", role: "assistant", content: env([["type": "thinking", "thinking": "secret thoughts"], t("Looking.")]), sentAt: "2026-10-18T09:00:01.000Z", turn: "t1", id: "a1")
        try f.addMessage("s", role: "assistant", content: env([["type": "tool_use", "id": "x", "name": "Bash", "input": ["command": "rm -rf"]]]), sentAt: "2026-10-18T09:00:02.000Z", turn: "t1", id: "tool")
        try f.addMessage("s", role: "user", content: #"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"x","content":"SECRET OUTPUT"}]}}"#, sentAt: "2026-10-18T09:00:03.000Z", turn: "t1", id: "res")
        try f.addMessage("s", role: "assistant", content: resultRow, sentAt: "2026-10-18T09:00:04.000Z", turn: "t1", id: "result")
        try f.addMessage("s", role: "assistant", content: env([t("Fixed it.")]), sentAt: "2026-10-18T09:00:05.000Z", turn: "t1", id: "a2")
        let (messages, complete) = try ConductorRegistry(database: f.database).transcript(sessionId: "s", limit: 50)
        #expect(messages.map(\.id) == ["u1", "a1", "a2"])
        #expect(messages.map(\.text) == ["fix the bug", "Looking.", "Fixed it."])
        #expect(messages.map(\.role) == [.user, .assistant, .assistant])
        #expect(messages[0].turnId == "t1")
        #expect(messages[0].at == ConductorTime.date("2026-10-18T09:00:00.000Z"))
        #expect(complete)
        let all = messages.map(\.text).joined()
        #expect(!all.contains("secret thoughts") && !all.contains("SECRET OUTPUT") && !all.contains("rm -rf"))
    }



    @Test func lastTurnTextTakesNewestTextOfNewestTurn() {
        let env = ConductorFixture.envelope, t = ConductorFixture.text
        let rows = [
            SessionMessageRecord(role: "assistant", content: resultRow, turnId: "t2"),
            SessionMessageRecord(role: "assistant", content: env([t("Pick one:\nA) x\nB) y")]), turnId: "t2"),
            SessionMessageRecord(role: "assistant", content: env([["type": "tool_use", "name": "Bash"]]), turnId: "t2"),
            SessionMessageRecord(role: "assistant", content: env([t("Looking...")]), turnId: "t2"),
            SessionMessageRecord(role: "user", content: "go", turnId: "t2"),
            SessionMessageRecord(role: "assistant", content: env([t("Older turn")]), turnId: "t1"),
        ]
        #expect(ConductorText.lastTurnText(rows: rows) == "Pick one:\nA) x\nB) y")
    }

}

struct ClaudeActivityTests {
    private func transcript(_ entries: [[String: Any]]) throws -> (URL, ClaudeActivityReader) {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("activity-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir.appendingPathComponent("-w-proj"), withIntermediateDirectories: true)
        let file = dir.appendingPathComponent("-w-proj/sess-1.jsonl")
        let body = try entries.map { String(data: try JSONSerialization.data(withJSONObject: $0), encoding: .utf8)! }.joined(separator: "\n") + "\n"
        try body.write(to: file, atomically: true, encoding: .utf8)
        return (file, ClaudeActivityReader(projectsDir: dir.path, codexSessionsDir: dir.appendingPathComponent("codex").path))
    }

    private static let at = "2026-09-26T03:00:00.000Z"
    private func block(_ id: String, _ content: [String: Any], sidechain: Bool = false) -> [String: Any] {
        var e: [String: Any] = ["type": "assistant", "timestamp": Self.at, "message": ["id": id, "role": "assistant", "content": [content]]]
        if sidechain { e["isSidechain"] = true }
        return e
    }
    private func user(_ content: Any) -> [String: Any] {
        ["type": "user", "timestamp": "2026-09-26T02:59:00.000Z", "message": ["content": content]]
    }

    @Test func listsCurrentTurnEachBlockOnce() throws {
        let edit: [String: Any] = ["type": "tool_use", "id": "t1", "name": "Edit", "input": ["file_path": "/w/src/timer.ts", "old_string": "SECRET RAW"]]
        let (file, reader) = try transcript([
            user("an earlier question"),
            ["type": "assistant", "timestamp": Self.at,
             "message": ["id": "m0", "role": "assistant", "stop_reason": "end_turn", "content": [["type": "text", "text": "An earlier answer."]]]],
            user("fix the flaky test"),
            block("m1", ["type": "thinking", "thinking": "The retry loop races the timer."]),
            block("m1", ["type": "text", "text": "Found it; patching the timer."]),
            block("m1", edit),
            block("m1", edit),  // re-written while streaming
            user([["type": "tool_result", "tool_use_id": "t1", "content": "ok"]]),
            block("m2", ["type": "tool_use", "id": "t2", "name": "Bash", "input": ["command": "npm test", "description": "Run tests"]]),
        ])
        let feed = reader.activity(agent: .claude, transcriptPath: file.path)
        #expect(feed.total == 4)
        #expect(feed.steps.map(\.kind) == ["thinking", "note", "tool", "tool"])
        #expect(feed.steps.map(\.text) == ["The retry loop races the timer.", "Found it; patching the timer.", "Edit timer.ts", "Run tests"])
        #expect(feed.steps[0].at == ConductorTime.date(Self.at))
        #expect(!feed.steps.map(\.text).joined().contains("SECRET RAW"))
    }

    @Test func workerReportingInDoesNotStartNewTurn() throws {
        let (file, reader) = try transcript([
            user("render all nine scenes"),
            block("m1", ["type": "tool_use", "id": "a1", "name": "Agent", "input": ["description": "scene 1", "run_in_background": true]]),
            user("<task-notification>\n<task-id>x</task-id>\n<status>completed</status>\n<summary>Agent \"scene 1\" finished</summary>"),
            block("m2", ["type": "text", "text": "Scene 1 is in."]),
        ])
        let steps = reader.activity(agent: .claude, transcriptPath: file.path).steps
        #expect(steps.map { "\($0.kind): \($0.text)" } == [
            "tool: Start scene 1 in the background", "background: Agent \"scene 1\" finished", "note: Scene 1 is in.",
        ])
    }


    @Test func readsOnlyTheTail() throws {
        // A multi-megabyte head with a user turn, then a short tail: the old turn must not matter
        // and a cut first line must not break parsing.
        let (file, reader) = try transcript([user("go")])
        var data = try Data(contentsOf: file)
        let filler = Data(("{\"type\":\"user\",\"message\":{\"content\":\"" + String(repeating: "x", count: 1000) + "\"}}\n").utf8)
        for _ in 0..<600 { data.append(filler) }  // ~600 KB
        let tail = try JSONSerialization.data(withJSONObject: block("m9", ["type": "tool_use", "id": "z", "name": "Read", "input": ["file_path": "/w/last.ts"]]))
        data.append(tail); data.append(Data("\n".utf8))
        try data.write(to: file)
        let feed = reader.activity(agent: .claude, transcriptPath: file.path)
        #expect(feed.steps.map(\.text) == ["Read last.ts"])
    }




}

struct RecordingSender: ConductorSender {
    let isReady: Bool
    let result: SendResult
    let calls = CallLog()
    final class CallLog: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [String] = []
        func add(_ s: String) { lock.withLock { items.append(s) } }
        var all: [String] { lock.withLock { items } }
    }
    func send(workspaceId: String, sessionId: String, text: String) async -> SendResult {
        calls.add("\(workspaceId)/\(sessionId)/\(text)")
        return result
    }
}

struct ConductorLocalAdapterTests {
    private func fixture() throws -> ConductorFixture {
        let f = try ConductorFixture()
        try f.exec("INSERT INTO workspaces (id, repository_id, directory_name, branch, state) VALUES ('w2', 'r1', 'old', 'old-branch', 'archived')")
        try f.addSession("run", status: "waiting", title: "Running", updatedAt: "2026-10-18T09:59:00.000Z")
        try f.addSession("blocked", status: "needs_user_input", title: "Blocked", updatedAt: "2026-10-18 09:58:00")
        try f.addSession("done", title: "Done", lastUser: iso(minutesAgo: 6), updatedAt: iso(minutesAgo: 3))
        try f.addMessage("done", role: "assistant", content: resultRow, sentAt: iso(minutesAgo: 5))
        try f.addSession("old", title: "Old", lastUser: "2026-10-01T00:00:00.000Z", updatedAt: "2026-10-18 08:00:00")
        try f.addMessage("old", role: "assistant", content: resultRow, sentAt: "2026-10-01T00:01:00.000Z")
        try f.addSession("closed", status: "working", title: "Closed", updatedAt: "2026-10-18T09:59:30.000Z", hidden: true)
        try f.addSession("archived", workspace: "w2", status: "working", title: "Archived ws", updatedAt: "2026-10-18T09:57:00.000Z")
        return f
    }

    private func adapter(_ f: ConductorFixture, sender: any ConductorSender = NullSender(), activeOnly: Bool = false) -> ConductorLocalAdapter {
        ConductorLocalAdapter(
            database: f.database, activityReader: ClaudeActivityReader(projectsDir: f.dir.path, codexSessionsDir: f.dir.path),
            sender: sender, activeOnly: activeOnly, now: { NOW })
    }

    @Test func discoverMapsStatesAndOmitsClosedChats() async throws {
        let f = try fixture()
        let sessions = try await adapter(f).discover()
        let byId = Dictionary(uniqueKeysWithValues: sessions.map { ($0.key.hostSessionId, $0) })
        #expect(byId["closed"] == nil)
        #expect(byId["run"]?.state == .working)
        #expect(byId["blocked"]?.state == .blocked)
        #expect(byId["done"]?.state == .finished)
        #expect(byId["old"]?.state == .idle)
        #expect(byId["run"]?.key.provider == "conductor")
        #expect(byId["run"]?.key.workspaceId == "w1")
        #expect(byId["run"]?.repoName == "squeak")
        #expect(byId["run"]?.branch == "feature")
        #expect(byId["run"]?.replyTarget == "run")
        #expect(byId["archived"]?.capabilities.send.isSupported == false)
        #expect(sessions.first?.key.hostSessionId == "run")  // newest by real recency
    }





    @Test func sendDelegatesToSender() async throws {
        let f = try fixture()
        let sender = RecordingSender(isReady: true, result: .accepted(via: "relay"))
        let a = adapter(f, sender: sender)
        let s = try await a.discover().first { $0.key.hostSessionId == "run" }!
        #expect(await a.send("hello", to: s, clientId: UUID()) == .accepted(via: "relay"))
        #expect(sender.calls.all == ["w1/run/hello"])
        #expect(await a.send("   ", to: s, clientId: UUID()) == .notSent(reason: "Nothing to send"))
        #expect(sender.calls.all.count == 1)
    }



}

struct PendingQuestionTests {
    private func tool(_ id: String, _ name: String, _ input: [String: Any]) -> String {
        // Hand-built so `"type":"assistant"` leads, as it does in Conductor's rows.
        let block: [String: Any] = ["type": "tool_use", "id": id, "name": name, "input": input]
        let blocks = String(data: try! JSONSerialization.data(withJSONObject: [block]), encoding: .utf8)!
        return #"{"type":"assistant","message":{"role":"assistant","content":\#(blocks)}}"#
    }
    private func answer(_ id: String) -> String {
        #"{"type":"user","message":{"role":"user","content":[{"type":"tool_result","tool_use_id":"\#(id)","content":"ok"}]}}"#
    }
    private let ask: [String: Any] = [
        "questions": [["question": "Which one?", "options": [["label": "A", "description": "a"], "B"]]]
    ]

    private func rows(_ cases: [String: (String, [String])]) throws -> [String: ConductorSessionRow] {
        let f = try ConductorFixture()
        for (id, (status, messages)) in cases {
            try f.addSession(id, status: status)
            for (i, m) in messages.enumerated() {
                try f.addMessage(id, role: "assistant", content: m, sentAt: iso(minutesAgo: Double(20 - i)))
            }
        }
        let list = try ConductorRegistry(database: f.database).listFleetSessions(limit: 50)
        return Dictionary(uniqueKeysWithValues: list.map { ($0.id, $0) })
    }

    @Test func pendingQuestionOnAWorkingChatIsBlockedWithItsText() throws {
        let q = tool("q1", "mcp__conductor__AskUserQuestion", ask)
        let byId = try rows([
            "pending": ("working", [q]),
            "answered": ("working", [q, answer("q1")]),
            "plan": ("working", [tool("p1", "ExitPlanMode", ["plan": "x"])]),
            "notLast": ("waiting", [q, tool("b1", "Bash", ["command": "ls"]), answer("b1")]),
            "ended": ("working", [q, resultRow]),
            "malformed": ("working", [#"{"type":"assistant","message":{"content":[{"type":"tool_use","name":"AskUserQuestion""#]),
            "idle": ("idle", [q]),
        ])
        #expect(byId["pending"]?.pendingQuestion == "Which one? [A / B]")
        #expect(ConductorStatus.state(of: byId["pending"]!, now: NOW) == .blocked)
        #expect(byId["answered"]?.pendingQuestion == nil)
        #expect(ConductorStatus.state(of: byId["answered"]!, now: NOW) == .working)
        #expect(byId["plan"]?.pendingQuestion == "has a plan for you to review")
        #expect(byId["notLast"]?.pendingQuestion == "Which one? [A / B]")
        #expect(byId["ended"]?.pendingQuestion == nil)
        #expect(byId["malformed"]?.pendingQuestion == nil)
        #expect(byId["idle"]?.pendingQuestion == nil)
    }


}

@Suite("Closing questions from the daemon")
struct ClosingQuestionTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func chat(_ id: String, _ state: SessionState, ago: TimeInterval = 5) -> HostSession {
        HostSession(
            key: SessionKey(provider: "conductor", workspaceId: "w", hostSessionId: id), state: state,
            lastActivityAt: now.addingTimeInterval(-ago), hostSessionId: id)
    }

    @Test func aFinishedChatTheDaemonSaysAsksBecomesBlockedWithTheQuestion() {
        let daemon = ["a": DaemonAskView(state: "finished", lastActivityAt: now.addingTimeInterval(-5), asks: "Want me to open a PR?")]
        let out = ConductorLocalAdapter.layAsks(daemon, over: [chat("a", .finished), chat("b", .finished), chat("c", .working)])
        #expect(out[0].state == .blocked)
        #expect(out[0].pendingQuestion == "Want me to open a PR?")
        #expect(out[1].state == .finished)
        #expect(out[2].state == .working)
    }



    @Test func withoutTheDaemonNothingChanges() async {
        let adapter = ConductorLocalAdapter(askSource: { nil }, now: { Date() })
        let sessions = [chat("a", .finished)]
        #expect(await adapter.layingAsks(over: sessions, at: now) == sessions)
    }
}

