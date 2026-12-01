import Foundation
import Testing
@testable import SqueakMacCore

// The daemon's PondEnding offer and sharing state, as the Mac draws them (issues #142, #143): the words come from the host, a
// view decides nothing about local versus shared, and Invite is on every Pond the person owns.
@Suite("Ending and sharing a Pond") struct PondEndOfferTests {
    private func pond(_ extra: String = "", role: String = "owner", local: Bool = false) -> PondSummary {
        // The daemon's offer for the person: an Owner deletes, anyone else leaves (the row carries it; the Mac makes none).
        let offer = extra.contains("endOffer") ? "" : #","endOffer":{"primary":"\#(role == "owner" ? "delete" : "leave")","words":{"menu":"m","title":"t","message":"m","button":"b"}}"#
        let json = """
        {"id":"p1","name":"Alpha","role":"\(role)","memberCount":3,"threadCount":0,"needsYou":0,"local":\(local),"status":"active"\(offer)\(extra)}
        """
        return try! PondRowJSON.summary(json)
    }

    @Test func drawsTheOfferTheDaemonSends() {
        let p = pond(#","sharing":"shared","endOffer":{"primary":"delete","words":{"menu":"Delete Pond…","title":"Delete Alpha for everyone?","message":"2 other people will lose access.","button":"Delete for everyone"}}"#)
        #expect(p.endOffer.primary == .delete)
        #expect(p.endOffer.words.menu == "Delete Pond\u{2026}")
        #expect(p.endOffer.words.button == "Delete for everyone")
        #expect(p.endOffer.blockedBy == nil)
        #expect(p.sharingState == .shared)
    }

    @Test func aLocalDeleteIsRemoveFromSqueakNotForEveryone() {
        let p = pond(#","sharing":"local","endOffer":{"primary":"delete","words":{"menu":"Remove from Squeak…","title":"Remove Alpha from Squeak?","message":"Squeak forgets this folder and its Pond. The folder and its files stay on your Mac.","button":"Remove from Squeak"}}"#, local: true)
        #expect(p.sharingState == .local)
        #expect(p.endOffer.words.menu == "Remove from Squeak\u{2026}")
        #expect(p.endOffer.words.title == "Remove Alpha from Squeak?")
    }

    @Test func aMemberLeavesAndAnEndedJoinIsRemoved() {
        #expect(pond(role: "member").endOffer.primary == .leave)
        let ended = try! PondRowJSON.summary(#"{"id":"p2","name":"Beta","role":"member","status":"removed","endOffer":{"primary":"forget","words":{"menu":"Remove Pond\u2026","title":"Remove Beta?","message":"It leaves your list.","button":"Remove"}}}"#)
        #expect(ended.endOffer.primary == .forget && ended.endOffer.words.menu == "Remove Pond\u{2026}")
    }

    @Test func anUnfinishedEndKeepsItsSentenceForTryAgain() {
        let p = pond(#","ending":{"kind":"delete","line":"Couldn't finish deleting Alpha.","failed":"Squeak couldn't end the Pond in the cloud. Try again."}"#)
        #expect(p.ending?.kind == .delete)
        #expect(p.ending?.failed == "Squeak couldn't end the Pond in the cloud. Try again.")
        #expect(pond().ending == nil)
    }

    @Test func aSharingStateOutsideTheThreeReadsFromTheRow() {
        #expect(pond(#","sharing":"sharing""#, local: true).sharingState == .sharing)
        #expect(pond(#","sharing":"???""#, local: true).sharingState == .local)
        #expect(pond().sharingState == .shared)
    }

    @Test func inviteIsOnEveryPondThePersonOwns() {
        // A local Pond: no Ducks, no page read yet, no cloud record.
        #expect(pond(local: true).mayInvite())
        #expect(pond().mayInvite())
        #expect(!pond(role: "member").mayInvite())
        #expect(!pond(role: "viewer").mayInvite())
        // The page's verdicts win once they are read.
        #expect(!pond().mayInvite(can: PondCan(PondVerdicts(map: ["invite": .refused(nil)]))))
        #expect(pond(role: "member").mayInvite(can: PondCan(PondVerdicts(map: ["invite": .allowed]))))
    }

    @Test func theInviteSheetSaysOnceThatInvitingShares() {
        #expect(InviteSheetPlan.note(for: .local) == "Inviting someone shares this Pond. Your Ducks stay private until you share them.")
        #expect(InviteSheetPlan.note(for: .sharing) != nil)
        #expect(InviteSheetPlan.note(for: .shared) == nil)
    }
}
