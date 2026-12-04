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

    @Test func theWaitingRequestsOnThePondViewDecodeWithWhoAskedAndWhat() throws {
        let json = #"{"pond":{"id":"p","name":"P"},"requests":[{"key":"r1","action":"start-duck","state":"open","mine":false,"memberId":"a","name":"Asha","title":"Login bug","text":"Fix it","at":1790000000000},{"key":"r2"}]}"#
        let d = try PondRowJSON.detail(json)
        #expect(d.requests.map(\.key) == ["r1", "r2"])
        #expect(d.requests[0].name == "Asha" && d.requests[0].text == "Fix it" && d.requests[0].at != nil && d.requests[0].isAskedOfMe)
        // An older host sends none.
        #expect(try PondRowJSON.detail(#"{"pond":{"id":"p","name":"P"}}"#).requests.isEmpty)
    }

    @Test func aViewerCannotMessageAndTheOwnerChoosesOnlyBetweenViewerAndMember() throws {
        let a = ThreadAccess(role: .viewer, starter: "s", me: "m", starterName: "Sibhi", can: .daemon(.viewer))
        #expect(a.composer(working: false) == .watchOnly(line: ThreadAccess.watchLine))
        #expect(ThreadAccess(role: .member, starter: "s", me: "m", starterName: "Sibhi", can: .daemon(.member)).composer(working: false) == .open(placeholder: "Message"))
        #expect(ThreadAccess(role: .member, starter: "s", me: "m", starterName: "S", can: .daemon(.member)).canAnswer)
        #expect(!ThreadAccess(role: .viewer, starter: "s", me: "m", starterName: "S", can: .daemon(.viewer)).canAnswer)
        #expect(PondMembers.rolesToChangeTo(try member(#"{"id":"a","role":"member"}"#), can: .daemon(.owner)) == [.viewer])
        #expect(PondMembers.rolesToChangeTo(try member(#"{"id":"v","role":"viewer"}"#), can: .daemon(.owner)) == [.member])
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
