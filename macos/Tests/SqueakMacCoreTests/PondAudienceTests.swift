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

    @Test func theChipSaysWhereTheOwnersPondLives() {
        #expect(make(.mac, local: true).chip == "Only on this Mac")
        #expect(make(.devices).chip == "On your devices")
        #expect(make(.people, people: 3).chip == "Shared with 3 people")
    }

    @Test func theStateLineFollowsTheAudience() {
        #expect(make(.mac, local: true).stateLine == "Only on this Mac")
        #expect(make(.devices).stateLine == "On your devices \u{00B7} Live")
        #expect(make(.people, people: 3).stateLine == "Shared with 3 people \u{00B7} Live")
    }

    @Test func aPondOnThisMacOnlyHasNothingToSayAboutLive() {
        let h = make(.mac, local: true)
        #expect(!h.showsLive && h.connectionNote == nil)
        #expect(make(.devices).showsLive)
    }

    @Test func withoutTheDaemonsWordTheChipReadsAsItAlwaysDidAndThereIsNoMenu() {
        let local = make(nil, local: true)
        #expect(local.chip == "Only on this Mac" && local.placement == nil)
        let shared = make(nil, people: 2)
        #expect(shared.chip == "Shared with 2 people" && shared.placement == nil)
    }

    @Test func aMemberHasOnlyWords() {
        let h = PondDashboardHeader.make(.init(role: .member, ownerName: "Sibhi", audience: .people).asDaemon())
        #expect(h.placement == nil)
        #expect(h.chip.contains("Sibhi"))
    }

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

    @Test func fromThisMacOnMyDevicesIsOpenAndSharedWithPeopleIsTheInviteSheet() {
        let h = make(.mac, local: true)
        #expect(option(h, .devices).disabledReason == nil)
        #expect(option(h, .people).disabledReason == nil)
        #expect(option(h, .mac).checked && option(h, .mac).disabledReason == nil)
    }

    @Test func signedOutOnMyDevicesIsClosedWithItsHelpAndTheOthersStayOpen() {
        let h = make(.mac, signedIn: false, local: true)
        #expect(option(h, .devices).disabledReason == "Sign in to open this Pond on your other devices")
        #expect(option(h, .people).disabledReason == nil)
    }

    @Test func fromPeopleTheTwoWaysBackAreClosedUntilEveryoneIsRemoved() {
        let h = make(.people, people: 2)
        #expect(option(h, .mac).disabledReason == "Remove everyone first")
        #expect(option(h, .devices).disabledReason == "Remove everyone first")
        #expect(option(h, .people).checked && option(h, .people).disabledReason == nil)
    }

    @Test func goingBackToThisMacAsksFirstAndSharingDoesNot() {
        let h = make(.devices, name: "Orchard")
        #expect(option(h, .mac).confirms && option(h, .mac).disabledReason == nil)
        #expect(!option(h, .devices).confirms)
        #expect(h.placement?.unshareTitle == "Take Orchard off your other devices? It stays on this Mac.")
    }

    @Test func changesThatWriteToTheCloudWaitWhileThePondCannotBeReached() {
        let off = make(.devices, canWrite: false)
        #expect(option(off, .mac).disabledReason == PondPlacement.offlineHelp)
        let mac = make(.mac, canWrite: false, local: true)
        #expect(option(mac, .devices).disabledReason == PondPlacement.offlineHelp)
        // The current step is never closed (a checked row only shows where it is).
        #expect(option(off, .devices).disabledReason == nil)
    }

    @Test func theViewHoldsNoWordsOfItsOwn() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac/Ponds")
        let text = try String(contentsOf: dir.appendingPathComponent("PondPlacementChip.swift"), encoding: .utf8)
        for sentence in ["Only on this Mac", "On my devices", "Remove everyone first", "Sign in to open this Pond"] {
            #expect(!text.contains(sentence), "\(sentence) belongs to PondPlacement")
        }
        #expect(text.contains("placement.options") && text.contains("placement.unshareTitle"))
    }
}
