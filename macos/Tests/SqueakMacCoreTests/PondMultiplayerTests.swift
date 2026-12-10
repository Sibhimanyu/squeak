import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PondMultiplayerTests {
    private func member(_ json: String) throws -> FlockMember { try JSONDecoder().decode(FlockMember.self, from: Data(json.utf8)) }

    @Test func thereIsNoPerMemberSwitchAndMemberStartIsAsking() throws {
        // A field the Mac does not read (canStartTasks, muted) changes nothing: a Member is a Member.
        let m = try member(#"{"id":"m","role":"member","canStartTasks":true,"muted":true}"#)
        #expect(m.role == .member)
        // Start for a Member asks the Owner's Mac (the Duck then waits for approval); a Viewer has no button.
        #expect(PondChrome(access: .remote, ownerName: "Sibhi", startAnswer: PondStartAnswer(may: true, runsOn: .owner)).start == .askOwner(label: "Ask Sibhi\u{2019}s Mac to start"))
        #expect(PondChrome(access: .remote, ownerName: "Sibhi", startAnswer: nil).start == .hidden)
    }

    @Test func aMembersOwnThreadIsMarkedPoweredByTheirMac() throws {
        let t = try JSONDecoder().decode(PondThread.self, from: Data(#"{"id":"t","title":"X","mode":"own","nest":"Aarav-mac","locked":true}"#.utf8))
        #expect(t.mode == .own)
        #expect(PondPoweredBy.line(nest: "Aarav-mac") == "on Aarav-mac")
        var row = PondChatRow(id: "1", title: "T", state: .working, local: nil, pondThread: "t", nest: "Aarav-mac", people: [])
        row.poweredBy = PondPoweredBy.line(nest: "Aarav-mac")
        #expect(row.visibility == "on Aarav-mac")
    }
}
