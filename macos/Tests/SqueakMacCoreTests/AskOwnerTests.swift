import Foundation
import Testing
@testable import SqueakMacCore

// 13.4a: a Member's refused action that the daemon marks askable (`me.askable`) offers "Ask <Owner>"; once asked it reads
// "Asked <Owner> · waiting" with Withdraw, and the offline sentence is the daemon's `connection.waiting`, never ours.
struct AskOwnerTests {
    private func detail(_ extra: String = "", can: String = #""start-duck":"Ducks start from the Room here.","approve-edit":"Only the Owner can do that.""#,
                        askable: String = #"["start-duck"]"#, connection: String = "") throws -> PondDetail {
        let json = #"""
        {"pond":{"id":"p","name":"P","role":"member","ownerName":"Sibhi Kumar"\#(connection)},
         "me":{"id":"a","role":"member","can":{\#(can)},"askable":\#(askable)}\#(extra)}
        """#
        return try PondRowJSON.detail(json)
    }

    @Test func aMemberWithAnAskableStartDuckGetsAskOwner() throws {
        let d = try detail()
        #expect(d.can.askable(.startDuck))
        var row = d.pond
        row.start = PondStartAnswer(may: false, refusal: .init(reason: "members-room", sentence: "Ducks start from the Room here."))
        #expect(PondChrome(access: .owner, ownerName: "Sibhi Kumar", pond: row, detail: d).start == .askOwner(label: "Ask Sibhi"))
        #expect(AskOwner.offer(.startDuck, can: d.can, ownerName: "Sibhi") == .askOwner(label: "Ask Sibhi"))
    }

    @Test func anOwnerOnlyActionOffersNothing() throws {
        let d = try detail()
        #expect(!d.can.askable(.approveEdit))
        #expect(AskOwner.offer(.approveEdit, can: d.can, ownerName: "Sibhi") == nil)
        #expect(AskOwner.offer(.invite, can: d.can, ownerName: "Sibhi") == nil)
    }

    @Test func anAllowedActionOrNoAskableListOffersNothing() throws {
        let allowed = try detail(can: #""start-duck":true"#)
        #expect(AskOwner.offer(.startDuck, can: allowed.can, ownerName: "Sibhi") == nil)
        let none = try detail(askable: "null")
        #expect(AskOwner.offer(.startDuck, can: none.can, ownerName: "Sibhi") == nil)
    }

    @Test func noOwnerNameSaysTheOwner() {
        let can = PondCan(PondVerdicts(map: ["start-duck": .refused("no")]), askable: [.startDuck])
        #expect(AskOwner.offer(.startDuck, can: can, ownerName: nil) == .askOwner(label: "Ask the owner"))
    }

    @Test func anOpenRequestOfMineReadsAskedWaitingWithWithdraw() throws {
        let d = try detail(#","requests":[{"key":"k1","requestId":"k1","action":"start-duck","state":"open","mine":true,"title":"Fix login","name":"Asha"},{"key":"k2","requestId":"k2","action":"start-duck","state":"open","mine":false,"title":"x","name":"Ravi"}]"#)
        let asked = AskOwner.asked(.startDuck, requests: d.requests, ownerName: "Sibhi Kumar", connection: d.pond.connection)
        #expect(asked == AskOwner.Asked(line: "Asked Sibhi \u{00B7} waiting", withdrawKey: "k1", waiting: nil))
    }

    @Test func aSettledOrOthersRequestIsNotAsked() throws {
        let d = try detail(#","requests":[{"key":"k1","requestId":"k1","action":"start-duck","state":"declined","mine":true},{"key":"k2","requestId":"k2","action":"start-duck","state":"open","mine":false}]"#)
        #expect(AskOwner.asked(.startDuck, requests: d.requests, ownerName: "Sibhi", connection: nil) == nil)
    }

    @Test func theWaitingSentenceIsTheDaemonsAndOnlyWhileTheOwnerIsOffline() throws {
        let off = #","connection":{"state":"owner-offline","line":"Sibhi’s Mac offline","waiting":"Sibhi will see this when their Mac is back"}"#
        let d = try detail(#","requests":[{"key":"k1","requestId":"k1","action":"start-duck","state":"open","mine":true}]"#, connection: off)
        #expect(d.pond.connection?.waiting == "Sibhi will see this when their Mac is back")
        #expect(AskOwner.asked(.startDuck, requests: d.requests, ownerName: "Sibhi", connection: d.pond.connection)?.waiting == "Sibhi will see this when their Mac is back")
        let live = PondConnectionInfo(state: .live, line: "Live")
        #expect(AskOwner.asked(.startDuck, requests: d.requests, ownerName: "Sibhi", connection: live)?.waiting == nil)
    }

    @Test func theHeaderHangsAskAndAskedOffTheStartControl() throws {
        let d = try detail()
        let facts = PondDashboardHeader.Facts(role: .member, isRemote: true, ownerName: "Sibhi", can: d.can, startReason: d.can.reason(.startDuck))
        #expect(PondDashboardHeader.make(facts).start == .ask(label: "Ask Sibhi", reason: "Ducks start from the Room here."))
        var asked = facts
        asked.requests = [AccessRequestRow(key: "k1", action: "start-duck", state: "open", mine: true)]
        #expect(PondDashboardHeader.make(asked).start == .asked(line: "Asked Sibhi \u{00B7} waiting", withdrawKey: "k1", waiting: nil))
        var viewer = facts
        viewer.can = PondCan(PondVerdicts(map: ["start-duck": .refused("No.")])); viewer.startReason = "No."
        #expect(PondDashboardHeader.make(viewer).start == .closed(reason: "No."))
    }
}
