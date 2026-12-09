import Foundation
import Testing
@testable import SqueakMacCore

// People and remote: the Invite sheet's tokens and refusals, the People sheet's rows, the Dashboard's avatars. Every sentence
// here is drawn from docs/mocks/2026-11-26/pond-dashboard (invite-sheet, people-sheet).

private let now = Date(timeIntervalSince1970: 1_800_000_000)
private func ms(_ ago: TimeInterval) -> Int { Int((now.timeIntervalSince1970 - ago) * 1000) }
private let hour: TimeInterval = 3600, day: TimeInterval = 86400

private func invite(_ id: String, _ email: String, _ state: PondInviteRecord.State, role: PondRole = .member,
                    created: TimeInterval = 3 * 86400, settled: TimeInterval? = nil) -> PondInviteRecord {
    PondInviteRecord(id: id, email: email, role: role, state: state, invitedBy: "Sibhi", createdAt: ms(created),
                     expiresAt: ms(created) + 7 * 86400_000, settledAt: settled.map { ms($0) } ?? 0)
}

private func person(_ id: String, _ name: String, _ role: PondRole, online: Bool = true, seen: TimeInterval? = nil, you: Bool = false) -> PondPerson {
    PondPerson(id: id, name: name, email: "\(name.lowercased())@x.app", role: role, online: online, lastSeenAt: seen.map { ms($0) }, you: you, fixed: role == .owner)
}

@Suite struct PondPeopleDecodingTests {
    @Test func peopleDecodeFromTheHostsShape() throws {
        let json = #"""
        {"cap":10,"members":[{"id":"m1","name":"Sibhi","email":"s@x.app","role":"owner","online":true,"lastSeenAt":null,"you":true},
        {"id":"m2","name":"Dev","email":"d@x.app","role":"viewer","online":false,"lastSeenAt":1700000000000,"you":false}],
        "invites":[{"id":"i1","email":"m@y.co","role":"member","state":"pending","invitedBy":"Sibhi","createdAt":1,"expiresAt":2,"settledAt":0},
        {"id":"i2","email":"z@y.co","role":"member","state":"someday","invitedBy":"Sibhi","createdAt":1,"expiresAt":2,"settledAt":0}]}
        """#
        let p = try JSONDecoder().decode(PondPeople.self, from: Data(json.utf8))
        #expect(p.cap == 10 && p.members.count == 2 && p.members[1].lastSeenAt == 1_700_000_000_000)
        #expect(p.members[0].you && p.members[0].role == .owner)
        // An invite in a state this app does not know is skipped, never drawn wrongly.
        #expect(p.invites.map(\.id) == ["i1"])
    }

}

@Suite struct InviteSheetPlanTests {
    @Test func tokensParseSplitLowercaseTrimAndDedupe() {
        var p = InviteSheetPlan(used: 3)
        p.add("Maya@Studio.co, priya@studio.co\n  maya@studio.co ;  bad")
        #expect(p.tokens.map(\.address) == ["maya@studio.co", "priya@studio.co", "bad"])
        #expect(p.tokens.map(\.valid) == [true, true, false])
        #expect(p.sendable == ["maya@studio.co", "priya@studio.co"])
    }

    @Test func roleDefaultsToMemberViewerSecond() {
        let p = InviteSheetPlan(used: 1)
        #expect(p.role == .member)
        #expect(InviteSheetPlan.roles == [.member, .viewer])
    }

    @Test func sentTokensLeaveAndRefusedStayWithTheirSentence() {
        var p = InviteSheetPlan(used: 4)
        p.add("maya@studio.co priya@studio.co asha@greenroom.app")
        p.apply([
            PondInviteOutcome(email: "maya@studio.co", ok: true, invite: invite("1", "maya@studio.co", .pending), message: nil),
            PondInviteOutcome(email: "priya@studio.co", ok: true, invite: invite("2", "priya@studio.co", .pending), message: nil),
            PondInviteOutcome(email: "asha@greenroom.app", ok: false, invite: nil, message: "Already a Member."),
        ])
        #expect(p.tokens.map(\.address) == ["asha@greenroom.app"])
        #expect(p.tokens[0].refusal == "Already a Member.")
        #expect(p.refusalLine == "asha@greenroom.app: Already a Member.")
        #expect(p.sentCount == 2)
        // A refused token is not sent again until it is removed.
        #expect(!p.canSend)
        p.remove("asha@greenroom.app")
        #expect(p.tokens.isEmpty)
    }

}

@Suite struct PeopleSheetPlanTests {
    private func plan(_ members: [PondPerson], _ invites: [PondInviteRecord] = []) -> PeopleSheetPlan {
        PeopleSheetPlan.make(PondPeople(cap: 10, members: members, invites: invites), now: now, can: .daemon(members.first(where: \.you)?.role ?? .viewer))
    }
    private let owner = person("o", "Sibhi", .owner, you: true)

    @Test func ownerCannotBeRemovedAndNeverSelf() {
        let p = plan([owner, person("a", "Asha", .member)])
        #expect(p.members.filter(\.canRemove).map(\.id) == ["a"])
    }

    @Test func joinedInvitesAreNotDrawnAndOldFinishedOnesAreDropped() {
        let p = plan([owner], [
            invite("j", "a@y.co", .joined, settled: 1 * hour),
            invite("old", "b@y.co", .declined, settled: 8 * day),
            invite("edge", "c@y.co", .withdrawn, settled: 6 * day),
        ])
        #expect(p.invites.map(\.id) == ["edge"])
    }

}

@Suite struct PondAvatarRowPeopleTests {

}
