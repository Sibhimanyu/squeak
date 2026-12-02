import Foundation
import Testing
@testable import SqueakMacCore

// 21.7b: a Room post, a Task action and an Ask answer carry a `key`; an uncertain retry sends the same key, a new action a
// fresh one, and a sure answer clears it. The transport is scripted: each request takes the next outcome.

private enum Outcome: Sendable {
    case ok(String)
    case status(Int, String)
    case fail(TransportError)
}

private final class Script: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var outcomes: [Outcome]
    private var log: [HTTPRequest] = []
    init(_ outcomes: [Outcome]) { self.outcomes = outcomes }
    var requests: [HTTPRequest] { lock.withLock { log } }
    var keys: [String?] { requests.map { r in r.body.flatMap { try? JSONDecoder().decode(NativeJSON.self, from: $0) }?["key"]?.string } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        let next: Outcome = lock.withLock {
            log.append(request)
            return outcomes.isEmpty ? .ok("{}") : outcomes.removeFirst()
        }
        switch next {
        case .ok(let b): return HTTPResponse(status: 200, body: Data(b.utf8))
        case .status(let s, let b): return HTTPResponse(status: s, body: Data(b.utf8))
        case .fail(let e): throw e
        }
    }
}

private let post = #"{"post":{"seq":1,"id":"c-x","author":{"kind":"person","name":"Me"},"kind":"message","level":"room","text":"hi","at":1}}"#
private let task = #"{"task":{"id":"j","messageId":"p1","text":"t","title":"T","state":"working","proposed":false,"createdAt":1,"updatedAt":1}}"#

private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n = 0
    func next() -> String { lock.withLock { n += 1; return String(format: "gen-key-%04d", n) } }
}

private func host(_ t: Script) -> NativeHostClient {
    let c = Counter()
    return NativeHostClient(
        baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, sendRetryDelays: [],
        keyGenerator: { c.next() })
}

@Suite struct RoomActionKeyTests {
    @Test func theRealGeneratorMakesValidKeys() {
        let k = NativeHostClient.randomActionKey()
        #expect(k.count == 32)
        #expect(k.range(of: "^[A-Za-z0-9_-]{8,64}$", options: .regularExpression) != nil)
        #expect(NativeHostClient.randomActionKey() != k)
    }

    @Test func sendActAndAnswerPutAKeyInTheBody() async throws {
        let t = Script([.ok(post), .ok(task), .ok("{}")])
        let h = host(t)
        _ = try await RoomClient(host: h).send(project: "p", text: "hi")
        _ = try await RoomClient(host: h).act(project: "p", jobId: "j", action: .newThread)
        try await h.respond(requestId: "r1", allow: true, answers: .object(["q": .string("a")]))
        #expect(t.keys == ["gen-key-0001", "gen-key-0002", "gen-key-0003"])
        let act = try #require(t.requests[1].body.flatMap { try? JSONDecoder().decode(NativeJSON.self, from: $0) })
        #expect(act["action"]?.string == "new")
    }

    @Test func twoDifferentActionsGetDifferentKeys() async throws {
        let t = Script([.ok(post), .ok(post)])
        let h = host(t)
        _ = try await RoomClient(host: h).send(project: "p", text: "one")
        _ = try await RoomClient(host: h).send(project: "p", text: "two")
        #expect(Set(t.keys.compactMap { $0 }).count == 2)
    }

    @Test func theSameWordsSentAgainAfterASureSuccessGetAFreshKey() async throws {
        let t = Script([.ok(post), .ok(post)])
        let h = host(t)
        _ = try await RoomClient(host: h).send(project: "p", text: "again")
        _ = try await RoomClient(host: h).send(project: "p", text: "again")
        #expect(t.keys == ["gen-key-0001", "gen-key-0002"])
    }

    @Test(arguments: [TransportError.timedOut, .connectionLost, .other("odd")])
    func anUncertainSendRetriesWithTheSameKey(failure: TransportError) async throws {
        let t = Script([.fail(failure), .ok(post)])
        let h = host(t)
        await #expect(throws: NativeHostError.self) { _ = try await RoomClient(host: h).send(project: "p", text: "hi") }
        _ = try await RoomClient(host: h).send(project: "p", text: "hi")
        #expect(t.keys == ["gen-key-0001", "gen-key-0001"])
        #expect(h.actionKeys.pendingCount == 0)
    }

    @Test func anUncertainActAndAnswerRetryWithTheSameKey() async throws {
        let t = Script([.fail(.timedOut), .ok(task), .fail(.connectionLost), .ok("{}")])
        let h = host(t)
        await #expect(throws: NativeHostError.self) { _ = try await RoomClient(host: h).act(project: "p", jobId: "j", action: .drop) }
        _ = try await RoomClient(host: h).act(project: "p", jobId: "j", action: .drop)
        await #expect(throws: NativeHostError.self) { try await h.respond(requestId: "r1", allow: false) }
        try await h.respond(requestId: "r1", allow: false)
        #expect(t.keys == ["gen-key-0001", "gen-key-0001", "gen-key-0002", "gen-key-0002"])
    }

    @Test func aHostRefusalEndsTheActionSoTheNextTryIsNew() async throws {
        let t = Script([.status(409, #"{"error":"already started"}"#), .ok(task)])
        let h = host(t)
        await #expect(throws: NativeHostError.self) { _ = try await RoomClient(host: h).act(project: "p", jobId: "j", action: .drop) }
        #expect(h.actionKeys.pendingCount == 0)
        _ = try await RoomClient(host: h).act(project: "p", jobId: "j", action: .drop)
        #expect(t.keys == ["gen-key-0001", "gen-key-0002"])
    }

    @Test func aSuccessClearsThePendingKey() async throws {
        let t = Script([.fail(.timedOut), .ok(post)])
        let h = host(t)
        _ = try? await RoomClient(host: h).send(project: "p", text: "hi")
        #expect(h.actionKeys.pendingCount == 1)
        _ = try await RoomClient(host: h).send(project: "p", text: "hi")
        #expect(h.actionKeys.pendingCount == 0)
    }
}
