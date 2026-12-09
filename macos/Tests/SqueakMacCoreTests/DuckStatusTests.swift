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

    @Test func aMissingRollupFailsTheDuckAndABadOneDrawsAsNothing() throws {
        // The daemon always sends `chatStatus`: the old words alone do not make a Duck (it is not drawn at all).
        #expect(throws: DecodingError.self) { try decode(#"{"id":"d","open":true,"state":"working","activity":"working","needsYou":true}"#) }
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

    @Test func anOlderDaemonsRoomThreadDrawsIdle() throws {
        let old = try thread(#"{"sessionId":"s","state":"working","open":true}"#)
        #expect(old.chatStatus == nil && RoomDucks.duck(old).presence == .idle)
        let bad = try thread(#"{"sessionId":"s","state":"waiting","open":true,"chatStatus":{"activity":"mystery","working":1,"needsYou":0}}"#)
        #expect(bad.chatStatus == nil && RoomDucks.duck(bad).presence == .idle)
    }

}
