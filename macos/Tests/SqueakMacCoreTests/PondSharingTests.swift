import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Pond sharing") struct PondSharingTests {
    private func pond(role: PondRole = .member, owner: String? = "Aarav Patel", local: Bool = false, status: String = "active", members: Int = 2) -> PondSummary {
        let json = """
        {"id":"p1","name":"test","role":"\(role.rawValue)","memberCount":\(members),"threadCount":0,"needsYou":0,"local":\(local),"status":"\(status)","endOffer":{"primary":"\(role == .owner ? "delete" : "leave")","words":{"menu":"m","title":"t","message":"m","button":"b"}}\(owner.map { ",\"ownerName\":\"\($0)\"" } ?? "")}
        """
        return try! PondRowJSON.summary(json)
    }

    @Test func sharedMeansActiveAndNotOwner() {
        #expect(PondSharing.isSharedWithMe(pond()))
        #expect(PondSharing.isSharedWithMe(pond(role: .viewer)))
        #expect(!PondSharing.isSharedWithMe(pond(role: .owner)))
        #expect(!PondSharing.isSharedWithMe(pond(local: true)))
        #expect(!PondSharing.isSharedWithMe(pond(status: "pending")))
        #expect(!PondSharing.isSharedWithMe(nil))
    }

    @Test func badgeNamesTheSharer() {
        #expect(PondSharing.badge(for: pond()) == .init(initials: "AP", label: "Aarav Patel\u{2019}s Pond \u{00B7} you\u{2019}re a Member"))
        #expect(PondSharing.badge(for: pond(owner: "sibhi")) == .init(initials: "S", label: "sibhi\u{2019}s Pond \u{00B7} you\u{2019}re a Member"))
        #expect(PondSharing.badge(for: pond(owner: nil)) == .init(initials: nil, label: "Shared with you \u{00B7} you\u{2019}re a Member"))
        #expect(PondSharing.badge(for: pond(role: .owner)) == nil)
    }

}
