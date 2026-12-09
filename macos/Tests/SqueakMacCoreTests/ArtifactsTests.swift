import Foundation
import Testing
@testable import SqueakMacCore

private final class Replier: HTTPTransport, @unchecked Sendable {
    var last: HTTPRequest?
    let reply: String
    init(_ reply: String) { self.reply = reply }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        last = request
        return HTTPResponse(status: 200, body: Data(reply.utf8))
    }
}

@Suite struct ArtifactsTests {
    private func item(_ path: String, duck: String? = nil, id: String? = nil, at: Double, branch: String? = nil) -> ArtifactItem {
        ArtifactItem(path: path, duckId: id ?? duck, duckName: duck, branch: branch, modifiedAt: Date(timeIntervalSince1970: at))
    }

    @Test func groupsByDuckNewestFirst() {
        let groups = Artifacts.grouped([
            item("/a/old.png", duck: "Pip", at: 10), item("/a/main.pdf", at: 50), item("/a/new.png", duck: "Pip", at: 30),
            item("/a/other.svg", duck: "Moss", at: 40),
        ])
        #expect(groups.map(\.title) == ["Main", "Moss", "Pip"])
        #expect(groups[2].items.map(\.name) == ["new.png", "old.png"])
        #expect(Artifacts.grouped([]).isEmpty)
    }

    @Test func hostRouteDecodesAndSkipsBadRows() async throws {
        let t = Replier(#"{"artifacts":[{"path":"/r/a.html","name":"a.html","kind":"page","duckId":"d","duckName":"Pip","branch":"b","source":"shown","modifiedAt":1700000000000,"size":12},{"nope":1},{"path":"/r/b.psd","kind":"zzz","source":"found"}]}"#)
        let c = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" })
        let rows = try await c.artifacts(projectId: "p 1")
        #expect(t.last?.url.path == "/native/projects/p%201/artifacts" || t.last?.url.path == "/native/projects/p 1/artifacts")
        #expect(rows.count == 2 && rows[0].shown && rows[0].duckName == "Pip" && rows[0].kind == .page && rows[0].size == 12)
        #expect(rows[0].modifiedAt == Date(timeIntervalSince1970: 1_700_000_000))
        #expect(rows[1].kind == .other && !rows[1].shown && rows[1].name == "b.psd")
    }

    @Test func searchFiltersByNamePathDuckBranchAndKind() {
        let a = ArtifactItem(path: "/r/poster/Hero.psd", duckName: "Pip", branch: "feature/Hero")
        let b = ArtifactItem(path: "/r/docs/plan.html", duckName: "Quill", branch: "main")
        let c = ArtifactItem(path: "/r/out/deck.pptx")
        let all = [a, b, c]
        #expect(Artifacts.filter(all, query: "") == all)
        #expect(Artifacts.filter(all, query: "   ") == all)
        #expect(Artifacts.filter(all, query: "HERO") == [a])
        #expect(Artifacts.filter(all, query: "docs/") == [b])
        #expect(Artifacts.filter(all, query: "quill") == [b])
        #expect(Artifacts.filter(all, query: "feature") == [a])
        #expect(Artifacts.filter(all, query: "slides") == [c])
        #expect(Artifacts.filter(all, query: "photoshop") == [a])
        #expect(Artifacts.filter(all, query: "pip psd") == [a])
        #expect(Artifacts.filter(all, query: "pip html").isEmpty)
        #expect(Artifacts.noMatch(" zzz ") == "No artifacts match \u{201C}zzz\u{201D}.")
    }
}
