import Foundation
import SqueakIcons
import XCTest
@testable import SqueakCore

final class StatusGlyphTests: XCTestCase {
    private func chat(_ state: String, ducklings: Int? = nil, question: Bool = false) -> PhoneSnapshot.Session {
        var s = PhoneSnapshot.Session(
            key: UUID().uuidString, conductorSessionId: nil, label: "a", agent: "claude", state: state,
            lastActivityAt: "2026-11-09T10:00:00Z", detail: nil, git: nil, contextPercent: nil,
            turnId: nil, message: nil, choices: nil, title: "t")
        if let ducklings { s.ducklings = .init(running: ducklings, items: []) }
        return s
    }

    func testRollupPrecedenceAndDucklings() {
        XCTAssertEqual(StatusRollup(sessions: []).activity, .idle)
        XCTAssertEqual(StatusRollup(sessions: [chat("finished"), chat("idle")]).activity, .idle)
        let held = StatusRollup(sessions: [chat("finished", ducklings: 1), chat("working")])
        XCTAssertEqual(held, StatusRollup(activity: .working, working: 2, needsYou: 0))
        XCTAssertEqual(StatusRollup(sessions: [chat("error"), chat("working")]).activity, .working)
        XCTAssertEqual(StatusRollup(sessions: [chat("error"), chat("finished")]).activity, .error)
        XCTAssertEqual(StatusRollup(sessions: [chat("awaiting_approval"), chat("working")]),
                       StatusRollup(activity: .needsYou, working: 1, needsYou: 1))
    }



    func testGlyphOnlyForWorkAndNeverFrozen() {
        for a in [StatusRollup.Activity.idle, .needsYou, .error] {
            XCTAssertEqual(StatusRollup(activity: a).glyph(macIsLive: true, reduceMotion: false), .none)
            XCTAssertEqual(StatusRollup(activity: a).glyph(macIsLive: true, reduceMotion: true), .none)
        }
        let working = StatusRollup(activity: .working, working: 1)
        XCTAssertEqual(working.glyph(macIsLive: true, reduceMotion: false), .animatedGlyph)
        XCTAssertEqual(working.glyph(macIsLive: true, reduceMotion: true), .reduceMotionIcon)
        // A silent Mac's "working" is stale: no glyph, not a held one.
        XCTAssertEqual(working.glyph(macIsLive: false, reduceMotion: false), .none)
    }
}

/// Background ducklings (.context/ducklings/CONTRACT.md): optional on the session, absent from an older Mac.
final class DucklingsTests: XCTestCase {
    private func session(_ extra: String, state: String = "idle") throws -> PhoneSnapshot.Session {
        let json = """
        {"v":1,"mac":"Mac","generatedAt":"2026-11-12T00:00:00Z","duck":{"blockedCount":0,"workingCount":0},
         "sessions":[{"key":"k","label":"a · b","agent":"claude","state":"\(state)","lastActivityAt":"2026-11-12T00:00:00Z"\(extra)}]}
        """
        return try JSONDecoder().decode(PhoneSnapshot.self, from: Data(json.utf8)).sessions[0]
    }


    func testIdleChatWithRunningHelpersIsReady() throws {
        let s = try session(#","ducklings":{"running":1,"items":[{"id":"a","kind":"agent","title":"Find callers","model":"Sonnet 5.5","status":"running","startedAt":"2026-11-12T00:00:00Z"},{"id":"b","kind":"shell","title":"npm test","status":"failed","startedAt":"2026-11-12T00:00:00Z","endedAt":"2026-11-12T00:01:00Z","summary":"exit 1"}]}"#)
        XCTAssertEqual(s.ducklingsRunning, 1)
        XCTAssertTrue(s.readyWithDucklings)
        XCTAssertEqual(s.helpers.map(\.label), ["Find callers", "npm test"])
        XCTAssertEqual(s.helpers[0].model, "Sonnet 5.5")
        XCTAssertTrue(s.helpers[0].canOpenDetail)
        XCTAssertFalse(s.helpers[1].canOpenDetail)
    }




}
