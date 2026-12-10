import Foundation
import Testing
@testable import SqueakMacCore

/// The Room's Duck thread: Swift reads what the daemon really sent. `src/native/fixtures/duck-thread.json` is written by the
/// daemon's test ("matches the fixture the Mac's decoder reads", `src/native/duck-thread.test.ts`), not by hand; the Mac decodes
/// it here and sends to the thread through the same client the panel uses.
private final class Replay: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var log: [HTTPRequest] = []
    let status: Int
    let body: String
    init(status: Int = 200, body: String) { self.status = status; self.body = body }
    var requests: [HTTPRequest] { lock.withLock { log } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { log.append(request) }
        return HTTPResponse(status: status, body: Data(body.utf8))
    }
}

private func client(_ t: Replay) -> RoomClient {
    RoomClient(host: NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, sendRetryDelays: []))
}

private func fixture() throws -> String {
    // The repo root is four levels above this file: SqueakMacCoreTests, Tests, macos, the repo.
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<4 { root.deleteLastPathComponent() }
    return try String(contentsOf: root.appendingPathComponent("src/native/fixtures/duck-thread.json"), encoding: .utf8)
}

@Suite("Duck thread, the daemon's real answer")
struct DuckThreadTests {
    @Test func theRealThreadDecodesEveryKindWithItsFields() async throws {
        let t = Replay(body: try fixture())
        let thread = try #require(try await client(t).duckThread(projectId: "p 1", sessionId: "s-1"))
        #expect(t.requests.first?.method == "GET")
        #expect(t.requests.first?.url.absoluteString.hasSuffix("/native/projects/p%201/room/ducks/s-1/thread") == true)
        #expect(thread.sessionId == "s-1" && thread.duckName == "Maple" && thread.latestSeq == 7)
        #expect(thread.chatStatus?.working == 0)
        #expect(thread.items.map(\.kind) == [.person, .tools, .duck, .ask, .person, .room, .ask])
        #expect(Set(thread.items.map(\.id)).count == thread.items.count)
        // Oldest first.
        #expect(thread.items.map(\.at) == thread.items.map(\.at).sorted())

        let person = thread.items[0]
        #expect(person.id == "p-t1" && person.text == "fix the bug" && person.author == DuckThreadAuthor(kind: .person, name: "Sam", me: true))
        let tools = thread.items[1]
        #expect(tools.count == 2 && tools.text == "ran 2 tools" && tools.author.kind == .duck)
        let quoted = thread.items[4]
        #expect(quoted.text == "why?" && quoted.quote == DuckThreadQuote(postId: "post-9", text: "Tests are red", author: "Pip"))
        let room = thread.items[5]
        #expect(room.id == "room-post-2" && room.author.name == "Pip" && room.text == "@Maple status?")

        let answered = try #require(thread.items[3].ask)
        #expect(answered.kind == .question && answered.open == false && answered.answer == "SQLite" && answered.recommended == "A")
        #expect(answered.options.map(\.text) == ["SQLite", "Postgres"] && answered.options[0].recommended)
        let approval = try #require(thread.items[6].ask)
        #expect(approval.kind == .approval && approval.open && approval.requestId == "r2")
        #expect(approval.options.map(\.decision) == ["allow", "deny"])
    }

    @Test func aLenientDecodeKeepsWhatItCanReadAndSkipsWhatItCannotPlace() throws {
        let json = """
        {"sessionId":"s","items":[
          {"id":"a","kind":"duck","at":"2026-12-06T10:00:00.000Z"},
          {"id":"b","kind":"from-the-future","at":"2026-12-06T10:00:01.000Z"},
          {"kind":"duck","at":"2026-12-06T10:00:02.000Z"},
          {"id":"c","kind":"person","at":"not a date"},
          {"id":"d","kind":"ask","at":"2026-12-06T10:00:03Z","ask":{"requestId":"r","kind":"mystery"}}
        ]}
        """
        let thread = try JSONDecoder().decode(DuckThread.self, from: Data(json.utf8))
        #expect(thread.items.map(\.id) == ["a", "d"])
        #expect(thread.duckName == "" && thread.latestSeq == 0 && thread.chatStatus == nil)
        #expect(thread.items[0].text == nil && thread.items[0].author.name == "")
        #expect(thread.items[1].ask?.kind == .question && thread.items[1].ask?.open == true)
    }

    @Test func sendingPostsTheTextAndOnlyTheQuotedPostsIdNeverMarkdown() async throws {
        let t = Replay(body: #"{"queued":false}"#)
        let answer = try await client(t).sendToDuckThread(projectId: "p", sessionId: "s-1", text: "why?", quotePostId: "post-9")
        #expect(answer == DuckThreadSendResult(queued: false))
        let sent = try #require(t.requests.first)
        #expect(sent.method == "POST" && sent.url.path.hasSuffix("/native/projects/p/room/ducks/s-1/thread"))
        let body = try #require(sent.body.flatMap { try? JSONDecoder().decode(NativeJSON.self, from: $0) })
        #expect(body["text"]?.string == "why?" && body["quotePostId"]?.string == "post-9")
        #expect(body["clientNonce"] == nil)
    }

    @Test func aRefusalSurfacesThePondsSentence() async throws {
        let t = Replay(status: 403, body: #"{"error":"Ducks answer in the Room here: say it there and the right one picks it up."}"#)
        do {
            try await client(t).sendToDuckThread(projectId: "p", sessionId: "s", text: "hi")
            Issue.record("a refused send must throw")
        } catch NativeHostError.http(let status, let message) {
            #expect(status == 403)
            #expect(message?.hasPrefix("Ducks answer in the Room here") == true)
        }
    }

    @Test func roomThreadDecodesCaptionAndToleratesAbsence() throws {
        let with = #"{"sessionId":"s1","title":"T","state":"idle","caption":"Failed: Publishing"}"#
        let without = #"{"sessionId":"s1","title":"T","state":"idle"}"#
        #expect(try JSONDecoder().decode(RoomThread.self, from: Data(with.utf8)).caption == "Failed: Publishing")
        #expect(try JSONDecoder().decode(RoomThread.self, from: Data(without.utf8)).caption == nil)
    }

    @Test func nativeRowDecodesCaption() throws {
        let with = #"{"id":"a","caption":"now: Running swift test…"}"#
        let without = #"{"id":"a"}"#
        #expect(try JSONDecoder().decode(NativeSession.self, from: Data(with.utf8)).caption == "now: Running swift test…")
        #expect(try JSONDecoder().decode(NativeSession.self, from: Data(without.utf8)).caption == nil)
    }
}
