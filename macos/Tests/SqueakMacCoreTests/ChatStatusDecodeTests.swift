import Foundation
import Testing
@testable import SqueakMacCore

// The rows in Fixtures/native/status-*.json are written by the daemon's own test (src/native/status-fixtures.test.ts), so
// these decode exactly what the host projects: one row per file, as `/native/sessions` sends it.

private func row(_ name: String) throws -> Data {
    let url = try #require(Bundle.module.url(forResource: "status-\(name)", withExtension: "json", subdirectory: "native"))
    return try Data(contentsOf: url)
}

private func host(_ name: String) throws -> HostSession {
    NativeAdapter.map(try JSONDecoder().decode(NativeSession.self, from: try row(name)), overlay: nil)
}

@Suite struct ChatStatusDecodeTests {
    @Test func awaitingPlanNeedsYouForAPlan() throws {
        let s = try #require(try host("awaiting-plan").chatStatus)
        #expect(s.needsYou?.reason == .plan)
        #expect(s.working == false && s.busy == true && s.recent == true)
        #expect(s.needsYou?.since == "2026-12-01T09:00:00.000Z")
    }

    @Test func ducklingOnlyIsReadyWithADucklingRunning() throws {
        let s = try #require(try host("duckling-only-working").chatStatus)
        #expect(s == ChatStatus(working: false, busy: true, needsYou: nil, recent: true, turnOpen: false, ducklingsRunning: 1))
    }

    @Test func failedUnseenNeedsYouForAFailure() throws {
        let s = try #require(try host("failed-unseen").chatStatus)
        #expect(s.needsYou?.reason == .failed)
        #expect(s.working == false)
    }

    @Test func stalledNeedsYouForAStall() throws {
        let s = try #require(try host("stalled").chatStatus)
        #expect(s.needsYou?.reason == .stalled)
        #expect(s.busy == true)
    }

    @Test func aMalformedStatusDecodesAsUnruledNotAThrow() throws {
        let json = #"{"id":"a","status":"idle","chatStatus":"nope"}"#
        let ns = try JSONDecoder().decode(NativeSession.self, from: Data(json.utf8))
        #expect(NativeAdapter.map(ns, overlay: nil).chatStatus == .unruled)
    }
}
