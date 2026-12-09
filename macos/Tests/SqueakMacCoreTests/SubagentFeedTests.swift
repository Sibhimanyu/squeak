import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Subagent feed")
struct SubagentFeedTests {
    private func feed(_ json: String) throws -> DaemonSubagentFeed {
        try JSONDecoder().decode(DaemonSubagentFeed.self, from: Data(json.utf8))
    }

    @Test func decodesTheRouteAndToleratesMissingFields() throws {
        let f = try feed(#"""
        {"taskId":"toolu_01abcdef","agentId":"a1b2c3d4e5","label":"Survey","status":"running","available":true,
         "steps":[{"kind":"tool","text":"Read a.ts","at":"2026-10-25T10:00:00.000Z"},{"kind":7},{"text":"note"}],
         "total":9,"startedAt":"2026-10-25T09:59:00Z","endedAt":null}
        """#)
        #expect(f.steps.count == 3 && f.steps[0].text == "Read a.ts" && f.steps[2].kind == "note")
        #expect(f.total == 9 && f.endedAt == nil && f.startedAt != nil)
        let empty = try feed("{}")
        #expect(empty.steps.isEmpty && empty.status == nil && empty.available == nil)
    }

    @Test func aFailedReadKeepsTheStepsAlreadyShown() throws {
        struct Boom: Error {}
        let shown = SubagentFeedPresentation.make(result: .success(try feed(#"{"status":"running","available":true,"steps":[{"kind":"note","text":"hi"}]}"#)))
        let after = SubagentFeedPresentation.make(result: .failure(Boom()), previous: shown)
        #expect(after.body == shown.body)
        #expect(SubagentFeedPresentation.make(result: .failure(Boom()), previous: nil, fallbackStatus: "done").body == .unreachable)
    }

    @Test func clientAsks404AsOlderDaemonAndNeverSendsABadId() async throws {
        let t = StubTransport(status: 404, body: "")
        let client = DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: t, tokenProvider: { "tok" })
        #expect(try await client.subagentActivity(sessionKey: "claude-transcript:s1", taskId: "toolu_01abcdef") == nil)
        #expect(t.paths.last?.contains("/control/session/claude-transcript:s1/subagent/toolu_01abcdef/activity") == true
                || t.paths.last?.contains("claude-transcript%3As1/subagent/toolu_01abcdef/activity") == true)
        let before = t.paths.count
        #expect(try await client.subagentActivity(sessionKey: "k", taskId: "../x") == nil)
        #expect(t.paths.count == before)
    }
}

private final class StubTransport: HTTPTransport, @unchecked Sendable {
    let status: Int, body: String
    private(set) var paths: [String] = []
    init(status: Int, body: String) { self.status = status; self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        paths.append(request.url.absoluteString)
        return HTTPResponse(status: status, body: Data(body.utf8))
    }
}
