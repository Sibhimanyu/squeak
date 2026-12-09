import Foundation
import Testing
@testable import SqueakMacCore

private final class Counting: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var paths: [String] = []
    private var calls = 0
    private let handler: @Sendable (Int, HTTPRequest) throws -> HTTPResponse
    init(_ handler: @escaping @Sendable (Int, HTTPRequest) throws -> HTTPResponse) { self.handler = handler }
    var count: Int { lock.withLock { calls } }
    var requestPaths: [String] { lock.withLock { paths } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        let n = lock.withLock { calls += 1; paths.append(request.url.path); return calls }
        return try handler(n, request)
    }
}

private func client(_ t: Counting) -> NativeHostClient {
    NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, sendRetryDelays: [0, 0])
}

private func row(_ seq: Int, _ kind: String, _ payload: String, role: String = "agent") -> NativeMessage {
    NativeMessage(seq: seq, role: role, kind: kind, payload: NativeJSON.parse(payload) ?? .null)
}

struct SendRetryTests {
    @Test func aRefusedConnectionIsTriedAgainTwiceThenGivesUp() async {
        let t = Counting { _, _ in throw TransportError.connectionRefused }
        await #expect(throws: NativeHostError.hostDown) { _ = try await client(t).send(id: "s", text: "x", mode: .queue) }
        #expect(t.count == 3)
    }

    @Test func aLaterTryThatGetsThroughSends() async throws {
        let t = Counting { n, _ in
            if n < 3 { throw TransportError.connectionRefused }
            return HTTPResponse(status: 200, body: Data(#"{"queued":false}"#.utf8))
        }
        #expect(try await client(t).send(id: "s", text: "x", mode: .queue) == false)
        #expect(t.count == 3)
    }

    @Test func aDroppedOrTimedOutSendIsNeverRepeated() async {
        for error in [TransportError.timedOut, .connectionLost] {
            let t = Counting { _, _ in throw error }
            await #expect(throws: (any Error).self) { _ = try await client(t).send(id: "s", text: "x", mode: .queue) }
            #expect(t.count == 1)
        }
    }

    @Test func anAnswerFromTheHostIsNeverRepeated() async {
        let t = Counting { _, _ in HTTPResponse(status: 500, body: Data(#"{"error":"boom"}"#.utf8)) }
        await #expect(throws: (any Error).self) { _ = try await client(t).send(id: "s", text: "x", mode: .queue) }
        #expect(t.count == 1)
    }
}

struct WarmAndEditsTests {

    @Test func allowEditsSendsItsDecisionAndOnlyEditToolsOfferIt() async throws {
        let t = Counting { _, _ in HTTPResponse(status: 200, body: Data(#"{"ok":true}"#.utf8)) }
        try await client(t).allowEditsForChat(requestId: "r1")
        #expect(t.requestPaths == ["/native/requests/r1"])
        #expect(NativeCards.isEditTool("Edit") && NativeCards.isEditTool("Write"))
        #expect(!NativeCards.isEditTool("Bash") && !NativeCards.isEditTool(""))
    }

}

struct RetryAndErrorTests {

}

struct NotifyGateAndWindowTests {

    @Test func windowStartMovesBackToTheTurnsFirstRow() {
        let ids = ["u1", "a1", "a2", "a3", "u2", "b1"]
        let turns: [String?] = ["t1", "t1", "t1", "t1", "t2", "t2"]
        #expect(TranscriptWindow.startIndex(rowIDs: ids, start: "a2") == 2)
        #expect(TranscriptWindow.startIndex(rowIDs: ids, start: "a2", turnIDs: turns) == 0)
        #expect(TranscriptWindow.startIndex(rowIDs: ids, start: "u2", turnIDs: turns) == 4)
        #expect(TranscriptWindow.visible(rowIDs: ids, start: "a3", turnIDs: turns) == 0..<6)
        #expect(TranscriptWindow.startIndex(rowIDs: ids, start: "a2", turnIDs: [nil, nil, nil, nil, nil, nil]) == 2)
    }
}
