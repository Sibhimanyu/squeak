import Foundation
import Testing
@testable import SqueakMacCore

private struct StubTransport: HTTPTransport {
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { HTTPResponse(status: 200, body: Data("{}".utf8)) }
}

@Suite struct RepoEventsTests {
    @Test func helloAndPushedRepoFramesBecomeEvents() async throws {
        let lines: @Sendable (HTTPRequest) -> AsyncThrowingStream<String, Error> = { req in
            #expect(req.url.path == "/native/repo-events/stream")
            #expect(req.headers["x-squeak-token"] == "tok")
            return AsyncThrowingStream { c in
                let frames = [
                    "event: hello", "data: {}", "",
                    "event: repo", #"data: {"projectId":"p1","workspaceId":"w1"}"#, "",
                    ": ping", "",
                    "event: repo", #"data: {"projectId":"p2"}"#, "",
                    "event: repo", "data: not json", "",
                ]
                for l in frames { c.yield(l) }
                c.finish()
            }
        }
        let host = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: StubTransport(), tokenProvider: { "tok" }, lineSource: lines)
        var seen: [RepoStreamEvent] = []
        for await e in host.repoEvents(sleep: { _ in throw CancellationError() }) { seen.append(e) }
        #expect(seen == [.connected, .changed(projectId: "p1", workspaceId: "w1"), .changed(projectId: "p2", workspaceId: nil)])
    }

    @Test func aHostWithoutTheRouteEndsTheStreamQuietly() async throws {
        let lines: @Sendable (HTTPRequest) -> AsyncThrowingStream<String, Error> = { _ in
            AsyncThrowingStream { $0.finish(throwing: NativeHostError.http(404, nil)) }
        }
        let host = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: StubTransport(), tokenProvider: { "tok" }, lineSource: lines)
        var seen: [RepoStreamEvent] = []
        for await e in host.repoEvents(sleep: { _ in throw CancellationError() }) { seen.append(e) }
        #expect(seen.isEmpty)
    }
}
