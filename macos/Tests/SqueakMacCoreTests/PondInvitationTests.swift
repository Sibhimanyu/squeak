import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PondInvitationTests {
    private func list(_ json: String) throws -> [PondInvitation] {
        struct R: Decodable { var invitations: [Failable<PondInvitation>] }
        return try JSONDecoder().decode(R.self, from: Data(json.utf8)).invitations.compactMap(\.value)
    }

    @Test func decodesTheDaemonsInvitationsAndSkipsABrokenOne() throws {
        let l = try list(#"{"invitations":[{"id":"i1","pondId":"p1","pondName":"Orchard","inviter":"Sibhi","role":"viewer","state":"pending","expiresAt":1800000000000},{"nope":1},{"id":"i2","pondId":"p2","pondName":"","inviter":"","role":"member","state":"joined","expiresAt":0}]}"#)
        #expect(l.map(\.id) == ["i1", "i2"])
        #expect(l[0].role == .viewer && l[0].state == .pending && l[0].expiresAt != nil)
        #expect(l[1].pondName == "A pond" && l[1].inviter == "A teammate" && l[1].state == .joined && l[1].expiresAt == nil)
        #expect(PondInvitations.toAnswer(l).map(\.id) == ["i1"])
        #expect(PondInvitations.line(l[0]) == "Sibhi invited you to Orchard as a viewer.")
    }

    @Test func oneNotificationPerInviteEverEvenAcrossReads() {
        let a = PondInvitation(id: "i1", pondId: "p1", pondName: "Orchard", inviter: "Sibhi")
        let joined = PondInvitation(id: "i2", pondId: "p2", pondName: "Barn", inviter: "Sam", state: .joined)
        let first = PondInvitations.notes(list: [a, joined], seen: [])
        #expect(first.notes.map(\.id) == ["pond-invite-i1"] && first.notes[0].kind == .invited && first.notes[0].pondId == "p1")
        // The same list again, and the invite gone then back: nothing more.
        #expect(PondInvitations.notes(list: [a], seen: first.seen).notes.isEmpty)
        let gone = PondInvitations.notes(list: [], seen: first.seen)
        #expect(PondInvitations.notes(list: [a], seen: gone.seen).notes.isEmpty)
        let b = PondInvitation(id: "i3", pondId: "p3", pondName: "Pier", inviter: "Ann")
        #expect(PondInvitations.notes(list: [a, b], seen: first.seen).notes.map(\.id) == ["pond-invite-i3"])
    }

    @Test func aSignedInInviteeWithNoPondOfTheirOwnLandsOnInvitations() {
        let pending = PondInvitation(id: "i1", pondId: "p1", pondName: "Orchard", inviter: "Sibhi")
        let joined = PondInvitation(id: "i2", pondId: "p2", pondName: "Barn", inviter: "Sam", state: .joined)
        func entry(_ list: [PondInvitation]) -> SetupEntry {
            SetupFlow(SetupFlowFacts(setup: SetupFacts(service: .notInstalled), signedIn: true,
                                     pendingInvitations: PondInvitations.toAnswer(list).count, ownPonds: 0, joinedPonds: 0),
                      progress: SetupProgress()).entry
        }
        #expect(entry([pending]) == .invitations)
        // A joined one is no longer waiting on an answer; nothing is left to answer.
        #expect(entry([joined]) != .invitations)
    }

    @Test func anAnswerReplacesOrDropsTheRow() {
        let a = PondInvitation(id: "a", pondId: "p1", pondName: "O", inviter: "S")
        let b = PondInvitation(id: "b", pondId: "p2", pondName: "B", inviter: "S")
        var joined = a; joined.state = .joined
        #expect(PondInvitations.applying(joined, to: [a, b]) == [joined, b])
        for gone in [PondInvitation.State.declined, .withdrawn, .expired] {
            var v = a; v.state = gone
            #expect(PondInvitations.applying(v, to: [a, b]) == [b])
        }
        #expect(PondInvitations.applying(b, to: [a]) == [a, b])
    }

}
