import Foundation
import Testing
@testable import SqueakMacCore

/// A daemon that behaves like the new `/state`: ETag on 200, 304 for a matching If-None-Match.
private actor ETagDaemon: HTTPTransport {
    var body: String
    var etag: String?
    private(set) var requests: [HTTPRequest] = []
    private(set) var sentValidators: [String?] = []
    init(body: String, etag: String? = "v1") { self.body = body; self.etag = etag }

    func set(body: String, etag: String?) { self.body = body; self.etag = etag }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        let given = request.headers["if-none-match"]
        sentValidators.append(given)
        if let etag, given == etag { return HTTPResponse(status: 304, headers: ["etag": etag]) }
        return HTTPResponse(status: 200, body: Data(body.utf8), headers: etag.map { ["etag": $0] } ?? [:])
    }
}

private final class Tick: @unchecked Sendable {
    private let lock = NSLock()
    private var t = Date(timeIntervalSince1970: 1_800_000_000)
    func now() -> Date { lock.withLock { t } }
    func advance(_ s: TimeInterval) { lock.withLock { t = t.addingTimeInterval(s) } }
}

private let stateA = #"{"active":[{"key":"conductor:c1","chatStatus":{"working":false,"busy":false,"recent":true},"origin":"conductor","agent":"claude","state":"working","title":"A"}]}"#
private let stateB = #"{"active":[{"key":"conductor:c1","chatStatus":{"working":false,"busy":false,"recent":true},"origin":"conductor","agent":"claude","state":"finished","title":"A"}]}"#

@Suite("State change detection")
struct StateChangeDetectionTests {
    fileprivate func client(_ t: ETagDaemon, window: TimeInterval = 0, clock: Tick = Tick()) -> DaemonClient {
        DaemonClient(baseURL: URL(string: "http://127.0.0.1:8477")!, transport: t, tokenProvider: { "tok" },
                     stateShareWindow: window, now: { clock.now() })
    }

    @Test func aSecondReadSendsTheETagAndSkipsTheDecodeOnA304() async throws {
        let d = ETagDaemon(body: stateA)
        let c = client(d)
        let first = try await c.state()
        let second = try await c.state()
        #expect(first.sessions.map(\.key) == second.sessions.map(\.key))
        #expect(await d.sentValidators == [nil, "v1"])
        #expect(c.stateCache.decodes == 1 && c.stateCache.notModified == 1)
    }

    @Test func aChangedBodyIsDecodedAndTheNewTagUsedNext() async throws {
        let d = ETagDaemon(body: stateA)
        let c = client(d)
        _ = try await c.state()
        await d.set(body: stateB, etag: "v2")
        let changed = try await c.state()
        #expect(changed.sessions.first?.state == "finished")
        _ = try await c.state()
        #expect(await d.sentValidators == [nil, "v1", "v2"])
        #expect(c.stateCache.decodes == 2)
    }

}

@Suite("Nudge pacing and name cache")
struct NudgePacingTests {
    @Test func aBurstOfNudgesIsSpacedByTheMinGapNotTheDebounce() {
        var p = NudgePacer(debounce: 0.2, minGap: 1.0)
        let t0 = Date(timeIntervalSince1970: 1000)
        #expect(p.delay(now: t0) == 0.2)            // nothing ran yet: just the debounce
        p.ran(at: t0)
        #expect(abs(p.delay(now: t0.addingTimeInterval(0.3)) - 0.7) < 1e-3) // 0.3 s after a refresh: wait out the gap
        #expect(p.delay(now: t0.addingTimeInterval(0.95)) == 0.2)           // never below the debounce
        #expect(p.delay(now: t0.addingTimeInterval(5)) == 0.2)              // quiet: answered promptly
    }

    @Test func requestRateUnderAStatusStormIsBoundedByTheGap() {
        // 100 nudges in 10 s (10/s, as a working agent produces): refreshes run at most once per minGap + debounce.
        var p = NudgePacer(debounce: 0.2, minGap: 1.0)
        var now = Date(timeIntervalSince1970: 0)
        var runs = 0
        var pendingAt: Date?
        for step in 0..<1000 {
            now = Date(timeIntervalSince1970: Double(step) * 0.01)
            if step % 10 == 0, pendingAt == nil { pendingAt = now.addingTimeInterval(p.delay(now: now)) }
            if let due = pendingAt, now >= due { p.ran(at: now); runs += 1; pendingAt = nil }
        }
        #expect(runs <= 11) // not the 100 nudges
        #expect(runs >= 8)
    }

}
