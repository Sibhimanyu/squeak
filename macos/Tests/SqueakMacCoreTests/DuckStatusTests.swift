import Foundation
import Testing

@testable import SqueakMacCore

/// Slice 01.7d: a Duck draws the daemon's own `chatStatus` rollup (`GET /native/projects/<id>/ducks`), never its `state` word.
@Suite struct DuckStatusTests {
    private func decode(_ json: String) throws -> PondDuck { try JSONDecoder().decode(PondDuck.self, from: Data(json.utf8)) }

    @Test func aWorkingDuckReadsItsRollup() throws {
        let d = try decode(#"{"id":"d","open":true,"currentSessionId":"s","chatStatus":{"activity":"working","working":1,"needsYou":0}}"#)
        #expect(d.chatStatus == StatusRollup(state: .working, working: 1) && d.activity == .working && !d.needsYou)
        #expect(RoomRoster.row(d).presence == .working && !RoomRoster.row(d).waitsOnPerson)
    }

    @Test func aWaitingDuckNeedsYouWhateverItsStateWordSays() throws {
        let d = try decode(#"{"id":"d","open":true,"state":"idle","activity":"idle","needsYou":false,"chatStatus":{"activity":"needs_you","working":0,"needsYou":1},"needsYouReason":"plan"}"#)
        #expect(d.activity == .needsYou && d.needsYou && d.needsYouReason == "plan")
        #expect(RoomRoster.row(d).presence == .waiting && RoomRoster.row(d).waitsOnPerson && RoomRoster.row(d).needsYou)
    }

    @Test func anUnseenFailureNeedsYouButDrawsNoWorkingOrWaitingMark() throws {
        let d = try decode(#"{"id":"d","open":true,"currentSessionId":"s","chatStatus":{"activity":"error","working":0,"needsYou":1},"needsYouReason":"failed"}"#)
        #expect(d.activity == .error && d.needsYou)
        #expect(RoomRoster.row(d).presence == .idle && !RoomRoster.row(d).waitsOnPerson)
        #expect(RoomRoster.row(d).presenceLine.hasPrefix("Hit an error"))
    }

    @Test func anOlderDaemonOrABadRollupDrawsAsNothing() throws {
        // The old words alone (no `chatStatus`) no longer make a Duck work or wait.
        let old = try decode(#"{"id":"d","open":true,"state":"working","activity":"working","needsYou":true}"#)
        #expect(old.chatStatus == nil && old.activity == .idle && !old.needsYou && RoomRoster.row(old).presence == .idle)
        let word = try decode(#"{"id":"d","open":true,"chatStatus":{"activity":"mystery","working":1,"needsYou":0}}"#)
        let shape = try decode(#"{"id":"d","open":true,"chatStatus":"working"}"#)
        #expect(word.chatStatus == nil && shape.chatStatus == nil && word.activity == .idle && shape.activity == .idle)
    }

    @Test func aClosedDuckIsOffWhateverItsRollupSays() throws {
        let d = try decode(#"{"id":"d","open":false,"chatStatus":{"activity":"needs_you","working":0,"needsYou":1}}"#)
        #expect(RoomRoster.row(d).presence == .off && !RoomRoster.row(d).waitsOnPerson && RoomRoster.row(d).needsYou)
    }

    // Slice 01.2c/01.7d follow-up: a Room thread carries the daemon's `chatStatus`, and its presence reads that, not `state`.
    private func thread(_ json: String) throws -> RoomThread { try JSONDecoder().decode(RoomThread.self, from: Data(json.utf8)) }

    @Test func aRoomThreadDrawsItsRollupWhateverItsStateWordSays() throws {
        let wait = try thread(#"{"sessionId":"s","state":"idle","open":true,"chatStatus":{"activity":"needs_you","working":0,"needsYou":1}}"#)
        #expect(wait.chatStatus == StatusRollup(state: .waiting, needsYou: 1) && RoomDucks.duck(wait).presence == .waiting)
        let work = try thread(#"{"sessionId":"s","state":"idle","open":true,"chatStatus":{"activity":"working","working":1,"needsYou":0}}"#)
        #expect(RoomDucks.duck(work).presence == .working)
        let failed = try thread(#"{"sessionId":"s","state":"idle","open":true,"chatStatus":{"activity":"error","working":0,"needsYou":1}}"#)
        #expect(RoomDucks.duck(failed).presence == .idle && RoomDucks.duck(failed).presenceLine.hasPrefix("Hit an error"))
        let closed = try thread(#"{"sessionId":"s","state":"working","open":false,"chatStatus":{"activity":"working","working":1,"needsYou":0}}"#)
        #expect(RoomDucks.duck(closed).presence == .off)
    }

    @Test func anOlderDaemonsRoomThreadDrawsIdle() throws {
        let old = try thread(#"{"sessionId":"s","state":"working","open":true}"#)
        #expect(old.chatStatus == nil && RoomDucks.duck(old).presence == .idle)
        let bad = try thread(#"{"sessionId":"s","state":"waiting","open":true,"chatStatus":{"activity":"mystery","working":1,"needsYou":0}}"#)
        #expect(bad.chatStatus == nil && RoomDucks.duck(bad).presence == .idle)
    }

    @Test func theCoreRoomDuckReadsNoStateWord() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMacCore/Room")
        let text = try String(contentsOf: root.appendingPathComponent("RoomDucks.swift"), encoding: .utf8)
        let hits = text.split(separator: "\n").filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") && $0.range(of: #"\bt\.state\b"#, options: .regularExpression) != nil }
        #expect(hits.isEmpty, "RoomDucks reads `t.chatStatus`, never the `state` word: \(hits)")
    }

    @Test func aPondThreadWordSaysItsStateInWords() {
        #expect([PondThreadState.needsYou, .working, .finished, .failed].map(\.word) == ["Needs you", "Working", "Finished", "Failed"])
    }

    @Test func aLocalChatReadsTheDaemonsStatus() {
        func chat(_ status: ChatStatus?) -> HostSession {
            var s = HostSession(key: SessionKey(provider: "squeak", hostSessionId: "x"), title: "x", repoName: "p", branch: nil, cwd: "/w", state: .finished, lastActivityAt: nil, workspaceName: "w")
            s.chatStatus = status
            return s
        }
        #expect(PondThreadState(chat(ChatStatus(working: true, busy: true, recent: true))) == .working)
        #expect(PondThreadState(chat(ChatStatus(working: false, busy: false, needsYou: .init(reason: .plan), recent: true))) == .needsYou)
        #expect(PondThreadState(chat(ChatStatus(working: false, busy: false, needsYou: .init(reason: .stalled), recent: true))) == .needsYou)
        #expect(PondThreadState(chat(ChatStatus(working: false, busy: false, needsYou: .init(reason: .failed), recent: true))) == .failed)
        #expect(PondThreadState(chat(ChatStatus(working: false, busy: false, recent: true))) == .finished)
        #expect(PondThreadState(chat(nil)) == .finished)
    }
}
