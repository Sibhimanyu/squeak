import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Pond open: which chat a click names, and a closed duck")
struct PondOpenResolverTests {
    private let known = ["s-1", "s-2", "host:with:colons"]

    @Test func aTurnIdResolvesToItsSession() {
        #expect(PondOpenResolver.sessionId(for: "s-2:turn-9", among: known) == "s-2")
    }

    @Test func aHostIdWithColonsIsNotPeeledWhenItIsKnown() {
        #expect(PondOpenResolver.sessionId(for: "host:with:colons", among: known) == "host:with:colons")
        #expect(PondOpenResolver.sessionId(for: "host:with:colons:t1", among: known) == "host:with:colons")
    }

    @Test func anUnknownIdResolvesToNothing() {
        #expect(PondOpenResolver.sessionId(for: "nope", among: known) == nil)
        #expect(PondOpenResolver.sessionId(for: "", among: known) == nil)
        #expect(PondOpenResolver.sessionId(for: "nope:s-1x", among: known) == nil)
    }

}

@Suite("Duck roster click")
struct DuckRosterClickTests {
    private func row(_ json: String) throws -> RosterDuck {
        let d = try PondRowJSON.duck(json)
        return RoomRoster.row(d)
    }

    @Test func unknownChatFailsLoudly() throws {
        let r = try row(#"{"id":"d1","name":"Pip","currentSessionId":"gone"}"#)
        #expect(RoomRoster.opening(r, known: ["s-1"]) == .failed("Couldn\u{2019}t open Pip"))
    }
}

