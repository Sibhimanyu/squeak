import Foundation
import Testing
@testable import SqueakMacCore

// Where a Pond lives: the daemon's `audience` word, the chip's words, and the Owner's three steps (PondPlacement). The daemon
// decides what is true; these tests pin only what the app words and which row is closed, and that a missing word changes nothing.
@Suite("Where a Pond lives")
struct PondAudienceTests {
    private static let endOffer = #"{"primary":"delete","words":{"menu":"Delete Pond","title":"Delete?","message":"m","button":"Delete"}}"#

    private func row(audience: String? = nil, ending: String? = nil) -> Data {
        var fields = [
            #""id":"p""#, #""name":"Orchard""#, #""role":"owner""#, #""memberCount":1"#, #""threadCount":0"#, #""needsYou":0"#,
            #""status":"active""#, #""statusLine":"Shared, and nobody has joined yet.""#, #""endOffer":\#(Self.endOffer)"#,
        ]
        if let audience { fields.append(#""audience":"\#(audience)""#) }
        if let ending { fields.append(#""ending":\#(ending)"#) }
        return Data(("{" + fields.joined(separator: ",") + "}").utf8)
    }

    private func make(_ audience: PondAudience?, people: Int = 1, signedIn: Bool = true, canWrite: Bool = true, local: Bool = false, name: String = "Orchard") -> PondDashboardHeader {
        PondDashboardHeader.make(.init(role: .owner, isLocal: local, people: people, canWrite: canWrite, audience: audience, signedIn: signedIn, name: name).asDaemon())
    }

    // MARK: Decoding

    @Test func theDaemonsAudienceWordIsDecodedAndAnUnknownOrMissingOneIsNil() throws {
        for (word, want) in [("mac", PondAudience.mac), ("devices", .devices), ("people", .people)] {
            #expect(try JSONDecoder().decode(PondSummary.self, from: row(audience: word)).audience == want)
        }
        #expect(try JSONDecoder().decode(PondSummary.self, from: row()).audience == nil)
        #expect(try JSONDecoder().decode(PondSummary.self, from: row(audience: "galaxy")).audience == nil)
    }

    @Test func anUnshareInProgressDecodesAsItselfAndIsNeverOneOfTheThreeEnds() throws {
        let unsharing = try JSONDecoder().decode(PondSummary.self, from: row(ending: #"{"kind":"unshare","line":"Taking Orchard off your devices…"}"#))
        #expect(unsharing.ending?.unsharing == true && unsharing.ending?.kind == nil)
        #expect(unsharing.ending?.line == "Taking Orchard off your devices\u{2026}")
        let deleting = try JSONDecoder().decode(PondSummary.self, from: row(ending: #"{"kind":"delete","line":"Deleting…","failed":"x"}"#))
        #expect(deleting.ending?.unsharing == false && deleting.ending?.kind == .delete && deleting.ending?.failed == "x")
    }

    // MARK: The chip

    // MARK: The owner's three steps

    private func titles(_ h: PondDashboardHeader) -> [String] { h.placement?.options.map(\.title) ?? [] }
    private func option(_ h: PondDashboardHeader, _ c: PondPlacement.Choice) -> PondPlacement.Option { h.placement!.options.first { $0.choice == c }! }

    @Test func theOwnerGetsTheThreeStepsInOrderWithACheckOnTheCurrentOne() {
        for (audience, current) in [(PondAudience.mac, PondPlacement.Choice.mac), (.devices, .devices), (.people, .people)] {
            let h = make(audience, people: audience == .people ? 2 : 1)
            #expect(titles(h) == ["Only on this Mac", "On my devices", "Shared with people\u{2026}"])
            #expect(h.placement?.options.filter(\.checked).map(\.choice) == [current])
        }
    }

    @Test func goingBackToThisMacAsksFirstAndSharingDoesNot() {
        let h = make(.devices, name: "Orchard")
        #expect(option(h, .mac).confirms && option(h, .mac).disabledReason == nil)
        #expect(!option(h, .devices).confirms)
        #expect(h.placement?.unshareTitle == "Take Orchard off your other devices? It stays on this Mac.")
    }

}
