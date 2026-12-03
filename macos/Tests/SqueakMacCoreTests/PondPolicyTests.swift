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

    @Test func threadComposerShowsTheDaemonsRefusal() {
        let can = PondCan(PondVerdicts(map: ["message-duck": .refused("Ducks answer in the Room here.")]))
        let a = ThreadAccess(role: .member, starter: "x", me: "a", starterName: "X", can: can)
        #expect(a.composer(working: false) == .watchOnly(line: "Ducks answer in the Room here."))
        #expect(PondThreadRules.composerPlaceholder(role: .member, working: false, can: can) == "Ducks answer in the Room here.")
        #expect(!a.gate(.stop).enabled)
    }

    @Test func aRetiredStartPolicyReadsAsRoom() throws {
        let json = #"{"reachDucks":"direct","startDucks":"members-approval"}"#
        let p = try JSONDecoder().decode(PondPolicy.self, from: Data(json.utf8))
        #expect(p.startDucks == .room)
        #expect(StartDucks.allCases == [.room, .members])
    }

    @Test func dashboardStartReadsTheDaemon() {
        let can = PondCan(PondVerdicts(map: ["start-duck": .refused("Ducks start from the Room here.")]))
        let h = PondDashboardHeader.make(.init(role: .member, isRemote: true, ownerName: "Sibhi", start: .own, can: can))
        #expect(h.start == .closed(reason: "Ducks start from the Room here."))
        #expect(PondDashboardBlocks.emptySentence(can: PondCan(PondVerdicts(map: ["post-room": .allowed, "start-duck": .refused("Ducks start from the Room here.")]))).contains("Room"))
    }

    @Test func ownerOnlyMenuItemsReadCan() {
        let refuse = PondCan(PondVerdicts(map: ["rename-pond": .refused(nil), "delete-pond": .allowed, "invite": .refused(nil)]))
        let h = PondDashboardHeader.make(.init(role: .owner, owns: true, can: refuse))
        #expect(!h.menu.contains(.rename) && h.menu.contains(.delete) && !h.showsInvite)
    }

    @Test func permissionsPickersAndBodies() {
        #expect(PondPermissions.reachChoices.map { PondPermissions.title($0) } == ["In the Room (default)", "Directly"])
        #expect(PondPermissions.startChoices.map { PondPermissions.title($0) } == ["From the Room (default)", "Freely"])
        #expect(PondPermissions.body(reach: .direct) == .object(["reachDucks": .string("direct")]))
        #expect(PondPermissions.body(start: .members) == .object(["startDucks": .string("members")]))
        #expect(PondPermissions.overrideBody(member: "m", reach: .set(nil), start: .set(.members))
                == .object(["overrides": .object(["m": .object(["reachDucks": .null, "startDucks": .string("members")])])]))
        #expect(PondPermissions.overrideBody(member: "m", start: .set(.room)) == .object(["overrides": .object(["m": .object(["startDucks": .string("room")])])]))
    }

    @Test func personMenuIsForTheOwnerOnOthersAndCustomLineShows() {
        let owner = PondCan(PondVerdicts(map: ["change-role": .allowed, "set-policy": .allowed]))
        #expect(PondPermissions.personMenu(owner: owner, you: false, connecting: false, fixed: false)?.offersPolicy == true)
        #expect(PondPermissions.personMenu(owner: owner, you: true, connecting: false, fixed: true) == nil)
        #expect(PondPermissions.personMenu(owner: owner, you: false, connecting: true, fixed: false) == nil)
        // The Owner's row is fixed (the daemon's `fixed`), whoever looks.
        #expect(PondPermissions.personMenu(owner: owner, you: false, connecting: false, fixed: true) == nil)
        let member = PondCan(PondVerdicts(map: ["change-role": .refused(nil), "set-policy": .refused(nil)]))
        #expect(PondPermissions.personMenu(owner: member, you: false, connecting: false, fixed: false) == nil)
        #expect(PondPermissions.customLine(PondEffectivePolicy(reachDucks: .direct, customReach: true)) == "Can message Ducks directly")
        #expect(PondPermissions.customLine(PondEffectivePolicy()) == nil)
    }

    /// No view compares a role to decide what is offered: every view asks `PondCan` (the daemon's `me.can`).
    @Test func noViewComparesARoleForTheseActions() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let files = try #require(FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil))
        let banned = [#"[rR]ole\.can(Message|Invite|RemoveMembers)\b"#, #"(myRole|role)\s*[!=]=\s*\.(owner|viewer|member)\b"#, #"\.caps\b"#]
        var hits: [String] = []
        for case let url as URL in files where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                let code = line.components(separatedBy: "//").first ?? line
                for b in banned where code.range(of: b, options: .regularExpression) != nil { hits.append("\(url.lastPathComponent):\(i + 1) \(line.trimmingCharacters(in: .whitespaces))") }
            }
        }
        #expect(hits.isEmpty, "views compare a role: \(hits)")
    }

    /// 02.6b: no view builds a `PondCan` from a role and none defaults a missing role to Owner (all of `Sources`, no allowlist).
    @Test func noRoleFallbackAnywhereInSources() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        let files = try #require(FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil))
        var hits: [String] = []
        for case let url as URL in files where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                let code = line.components(separatedBy: "//").first ?? line
                if code.contains("PondCan(role") || code.contains("?? .owner") { hits.append("\(url.lastPathComponent):\(i + 1)") }
            }
        }
        #expect(hits.isEmpty, "role fallbacks: \(hits)")
    }
}
