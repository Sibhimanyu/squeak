import Foundation
import Testing
@testable import SqueakMacCore

// docs/adr/0006-pond-policy.md: the Mac reads the daemon's `me.can`, `policy` and per-member answers, leniently.
struct PondPolicyTests {
    private func detail(role: String = "member") throws -> PondDetail {
        let json = #"{"pond":{"id":"p","name":"P","role":"\#(role)","memberCount":1,"threadCount":0,"needsYou":0,"status":"active","statusLine":"x","endOffer":{"primary":"leave","words":{"menu":"m","title":"t","message":"m","button":"b"}}},"me":{"id":"a","name":"A","role":"\#(role)","can":{}},"members":[{"id":"a","name":"A","role":"\#(role)","you":true}]}"#
        return try JSONDecoder().decode(PondDetail.self, from: Data(json.utf8))
    }

    @Test func decodesCanPolicyAndMemberPolicy() throws {
        let json = #"""
        {"pond":{"id":"p","name":"P","role":"member","memberCount":1,"threadCount":0,"needsYou":0,"status":"active","statusLine":"x","endOffer":{"primary":"leave","words":{"menu":"m","title":"t","message":"m","button":"b"}}},
         "policy":{"reachDucks":"room","startDucks":"members","overrides":{"a":{"reachDucks":"direct"}}},
         "me":{"id":"a","name":"A","role":"member","can":{"post-room":true,"message-duck":"Ducks answer in the Room here.","start-duck":true},
               "policy":{"reachDucks":"direct","startDucks":"members","custom":{"reachDucks":true,"startDucks":false}}},
         "members":[{"id":"a","name":"A","role":"member","you":true,"can":{"invite":"Only the Owner can do that."},
                     "policy":{"reachDucks":"direct","startDucks":"members","custom":{"reachDucks":true,"startDucks":false}}}]}
        """#
        let d = try JSONDecoder().decode(PondDetail.self, from: Data(json.utf8))
        #expect(d.policy?.startDucks == .members)
        #expect(d.policy?.overrides["a"]?.reachDucks == .direct)
        #expect(d.myPolicy == PondEffectivePolicy(reachDucks: .direct, startDucks: .members, customReach: true, customStart: false))
        #expect(d.can.allows(.postRoom) && d.can.allows(.startDuck))
        #expect(!d.can.allows(.messageDuck))
        #expect(d.can.reason(.messageDuck) == "Ducks answer in the Room here.")
        #expect(d.members[0].policy?.isCustom == true)
    }

    @Test func noVerdictsRefuseEverythingLikeAViewer() throws {
        for role in ["owner", "member", "viewer"] {
            let d = try detail(role: role)
            #expect(d.policy == nil && d.myPolicy == nil && d.me.can.map.isEmpty)
            for action in PondAction.allCases { #expect(!d.can.allows(action)) }
            #expect(d.can.reason(.invite) == nil)
            #expect(d.can(member: "a") == PondCan())
        }
    }

    @Test func badShapesNeverBreakThePond() throws {
        let json = #"""
        {"pond":{"id":"p","name":"P","role":"owner","memberCount":1,"threadCount":0,"needsYou":0,"status":"active","statusLine":"x","endOffer":{"primary":"leave","words":{"menu":"m","title":"t","message":"m","button":"b"}}},"policy":"nonsense",
         "me":{"id":"a","name":"A","role":"owner","can":["x"],"policy":7},
         "members":[{"id":"a","can":{"invite":3,"stop":true},"policy":{"reachDucks":"weird","custom":5}}]}
        """#
        let d = try JSONDecoder().decode(PondDetail.self, from: Data(json.utf8))
        #expect(d.pond.id == "p" && d.members.count == 1)
        #expect(d.policy == nil)
        #expect(!d.can.allows(.invite))
        #expect(d.members[0].can?.map["stop"] == .allowed && d.members[0].can?.map["invite"] == nil)
        #expect(d.members[0].policy?.reachDucks == .room)
    }

    @Test func unknownRoleIsAViewerAndNoVerdictsRefuseEverything() throws {
        let d = try detail(role: "admin")
        #expect(d.pond.role == .viewer && d.myRole == .viewer && d.members[0].role == .viewer)
        for action in PondAction.allCases { #expect(!PondCan().allows(action) && !d.can.allows(action)) }
        #expect(PondCan().reason(.startDuck) == nil)
        #expect(!PondCan(nil).allows(.startDuck))
    }

    @Test func canReadsTheDaemonsVerdictAndSentence() {
        let can = PondCan(PondVerdicts(map: ["start-duck": .refused("Ducks start from the Room here."), "invite": .allowed, "stop": .refused(nil)]))
        #expect(can.allows(.invite) && !can.allows(.startDuck) && !can.allows(.stop))
        #expect(can.reason(.startDuck) == "Ducks start from the Room here.")
        #expect(can.reason(.stop) == nil && can.reason(.invite) == nil)
        #expect(!can.allows(.deletePond))
    }

    @Test func ownerOnlyMenuItemsReadCan() {
        let refuse = PondCan(PondVerdicts(map: ["rename-pond": .refused(nil), "delete-pond": .allowed, "invite": .refused(nil)]))
        let h = PondDashboardHeader.make(.init(role: .owner, owns: true, can: refuse))
        #expect(!h.menu.map(\.item).contains(.rename) && h.menu.map(\.item).contains(.delete) && !h.showsInvite)
    }

}
