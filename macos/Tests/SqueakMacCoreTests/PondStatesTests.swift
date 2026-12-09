import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PondStatesTests {
    private func pond(_ json: String) throws -> PondSummary { try PondRowJSON.summary(json) }
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func decodesTheContractFields() throws {
        let p = try pond(#"{"id":"a","name":"greenroom","status":"pending","requestedRole":"member","statusLine":"Waiting for Sibhi to approve you as a member.","ownerName":"Sibhi","offline":true,"asOf":1800000000000,"offlineLine":"Can't reach."}"#)
        #expect(p.state == .pending && p.ownerName == "Sibhi" && p.offline && p.asOf != nil && p.offlineLine == "Can't reach.")
        let declined = try pond(#"{"id":"a","name":"x","status":"declined"}"#)
        #expect(declined.state == .declined && declined.isDeclined && declined.isTerminal && !declined.offline)
        #expect(try pond(#"{"id":"a","name":"x","status":"local"}"#).local)
        #expect(try pond(#"{"id":"a","name":"x"}"#).state == .active)
    }

    @Test func greyedRowsCoverWaitingAndEnded() throws {
        let list = try ["pending", "active", "removed", "local", "expired"].map { try pond(#"{"id":"\#($0)","name":"n\#($0)","status":"\#($0)"}"#) }
        #expect(PondStates.greyedRows(list).map(\.id) == ["pending", "removed", "expired"])
        #expect(PondStates.rowTitle(list[2]) == "nremoved \u{00B7} You were removed")
    }

    @Test func freshnessNeverDrawsAnEmptyPondAsReal() throws {
        let p = try pond(#"{"id":"a","name":"g"}"#)
        #expect(PondFreshness.of(detail: nil, pond: p, reading: true, failed: false) == .reading)
        #expect(PondFreshness.of(detail: nil, pond: p, reading: false, failed: true) == .couldntRead)
        let d = PondDetail(pond: p)
        #expect(PondFreshness.of(detail: d, pond: p, reading: true, failed: false) == .refreshing)
        #expect(PondFreshness.of(detail: d, pond: p, reading: false, failed: true) == .stale)
        #expect(PondFreshness.of(detail: d, pond: p, reading: false, failed: false) == .live)
        var off = p; off.offline = true; off.offlineLine = "Can't reach Squeak's cloud. Showing what was here at 10:42."; off.asOf = now
        let f = PondFreshness.of(detail: PondDetail(pond: off), pond: off, reading: false, failed: false)
        #expect(f.line == off.offlineLine && !f.canWrite && f.writesDisabledReason != nil)
        // An offline flag with no sentence is not drawn as offline: the daemon always words it.
        off.offlineLine = nil
        #expect(PondFreshness.of(detail: nil, pond: off, reading: false, failed: false) == .live)
    }

    @Test func threadRulesExplainWhoMaySendAndApprove() {
        #expect(PondThreadStatus.composerBlock(role: .viewer, asks: true, isStarter: false, starterName: "Aarav", can: .daemon(.viewer)) == "You\u{2019}re a viewer: you can read but not send.")
        #expect(PondThreadStatus.composerBlock(role: .member, asks: false, isStarter: false, starterName: "Aarav", can: .daemon(.member)) == "Only Aarav can message this duck while it runs without asking.")
        #expect(PondThreadStatus.composerBlock(role: .member, asks: false, isStarter: true, starterName: "Aarav", can: .daemon(.member)) == nil)
        #expect(PondThreadStatus.composerBlock(role: .member, asks: nil, isStarter: false, starterName: "Aarav", can: .daemon(.member)) == nil)
        #expect(PondThreadStatus.ownershipLine(starterName: "Aarav", isStarter: false) == "Approve and Stop stay with Aarav.")
        #expect(PondThreadStatus.ownershipLine(starterName: "Aarav", isStarter: true) == nil)
        #expect(!PondThreadStatus.canAnswer(role: .viewer, can: .daemon(.viewer)) && PondThreadStatus.canAnswer(role: .member, can: .daemon(.member)))
        #expect(PondThreadStatus.line(PondThread(id: "t", title: "T", stateLine: "Working on Aarav's Mac")) == "Working on Aarav's Mac")
        #expect(PondThreadStatus.line(PondThread(id: "t", title: "T", starterName: "Aarav", starterOnline: false)) == "Aarav\u{2019}s Mac is offline")
        #expect(PondThreadStatus.visibility(isPrivate: true) == "Private")
    }

    @Test func joinerNotificationsFollowTransitions() throws {
        func p(_ s: String) throws -> PondSummary { try pond(#"{"id":"a","name":"greenroom","status":"\#(s)","ownerName":"Sibhi"}"#) }
        let pending = try [p("pending")]
        #expect(PondNotes.joiner(old: pending, new: [try p("active")]).map(\.title) == ["You\u{2019}re in greenroom"])
        #expect(PondNotes.joiner(old: pending, new: [try p("declined")]).map(\.title) == ["Sibhi declined your request"])
        #expect(PondNotes.joiner(old: pending, new: [try p("expired")]).map(\.title) == ["This invite expired"])
        #expect(PondNotes.joiner(old: [try p("active")], new: [try p("removed")]).map(\.title) == ["You were removed from greenroom"])
        #expect(PondNotes.joiner(old: pending, new: pending).isEmpty)
        #expect(PondNotes.joiner(old: [], new: [try p("removed")]).isEmpty)
        #expect(PondNotes.joiner(old: pending, new: [try p("active")]).first?.pondId == "a")
    }

    @Test func joinedPondsGetASidebarRowEvenWithNoSessions() throws {
        let joined = PondSummary(id: "j", name: "Greenroom", projectId: nil)
        let mine = PondSummary(id: "m", name: "mine", projectId: "p1")
        #expect(PondSidebar.joinedNames([joined, mine], existing: ["mine"]) == ["Greenroom"])
        #expect(PondSidebar.joinedNames([joined], existing: ["greenroom"]).isEmpty)
        #expect(PondSidebar.tooltip(PondSummary(id: "l", name: "l", local: true)) == "Only on this Mac")
    }

}
