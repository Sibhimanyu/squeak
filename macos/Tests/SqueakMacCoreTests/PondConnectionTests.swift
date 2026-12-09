import Foundation
import Testing
@testable import SqueakMacCore

// Issue #130: one honest connection state. The daemon computes it; the Mac draws it. Actions are done only on cloud confirm.
@Suite struct PondConnectionTests {
    private func summary(_ json: String) throws -> PondSummary {
        try PondRowJSON.summary(json)
    }

    @Test func theDaemonsWordIsDecodedAndAnUnknownOneIsDropped() throws {
        let live = try summary(#"{"id":"p","connection":{"state":"live","line":"Live"}}"#)
        #expect(live.connection == PondConnectionInfo(state: .live, line: "Live"))
        let away = try summary(#"{"id":"p","connection":{"state":"owner-offline","line":"Sibhi’s Mac offline"}}"#)
        #expect(away.connection?.state == .ownerOffline)
        #expect(try summary(#"{"id":"p","connection":{"state":"teleporting","line":"?"}}"#).connection == nil)
        #expect(try summary(#"{"id":"p"}"#).connection == nil)
    }

    @Test func anOlderDaemonFallsBackToTheFreshnessReading() {
        #expect(PondConnection.resolve(nil, freshness: .offline(line: "x", asOf: nil), owner: false) == .ownerOffline)
        #expect(PondConnection.resolve(nil, freshness: .offline(line: "x", asOf: nil), owner: true) == .reconnecting)
        #expect(PondConnection.resolve(nil, freshness: .live, owner: true) == .live)
    }

}

@Suite struct PondActionTrackerTests {
    @Test func nothingIsDoneUntilTheCloudConfirms() {
        var t = PondActionTracker()
        t.begin("remove:p:m", .remove, who: "Aarav")
        #expect(t.line("remove:p:m") == "Removing Aarav\u{2026}")
        #expect(t.isPending("remove:p:m"))
        // A confirm that was never begun draws nothing.
        t.confirm("remove:p:other")
        #expect(t.line("remove:p:other") == nil)
        t.confirm("remove:p:m")
        #expect(t.line("remove:p:m") == "Aarav was removed.")
        #expect(!t.isPending("remove:p:m"))
    }

    @Test func aFailureStaysWithOneSentenceAndTryAgain() {
        var t = PondActionTracker()
        t.begin("leave:p", .leave)
        #expect(t.line("leave:p") == "Leaving\u{2026}")
        t.fail("leave:p", reason: "Squeak couldn't confirm leaving with the cloud. You're still in the Pond. Try again.")
        #expect(t.offersTryAgain("leave:p"))
        #expect(t.failure("leave:p") == "Squeak couldn\u{2019}t leave the Pond: Squeak couldn't confirm leaving with the cloud. You're still in the Pond. Try again.")
        #expect(PondActionWords.tryAgain == "Try again")
        // Try again puts it back to pending in place.
        t.begin("leave:p", .leave)
        #expect(t.line("leave:p") == "Leaving\u{2026}")
        #expect(!t.offersTryAgain("leave:p"))
    }

}
