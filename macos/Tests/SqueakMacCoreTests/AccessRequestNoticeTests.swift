import Foundation
import Testing
@testable import SqueakMacCore

// 13.4b: the Owner's side of "Ask <Owner>" (docs/mocks/2026-11-30/ask-the-owner, frames 3a-3c). An open access request is a
// Needs-you item and a notification with Allow once, Decline and Open; Always allow is never a notification action.
struct AccessRequestNoticeTests {
    private let pond = PondSummary(id: "p1", name: "greenroom")
    private func row(_ key: String = "k1", mine: Bool = false, state: String = "open") -> AccessRequestRow {
        AccessRequestRow(key: key, action: "start-duck", state: state, mine: mine, memberId: "a", name: "Asha", title: "Fix login", text: "Start a Duck to fix the login page")
    }

    @Test func anAccessRequestNoticeHasAllowOnceDeclineAndOpenButNeverAlwaysAllow() throws {
        let n = try #require(AccessRequestNotice(request: row(), pondId: "p1", pondName: "greenroom"))
        #expect(n.actions == [.allowOnce, .decline, .open])
        #expect(!n.actions.map(\.rawValue).contains("always-allow"))
        #expect(n.title == "Asha asks to start a Duck")
        #expect(n.body == "greenroom \u{00B7} \u{201C}Start a Duck to fix the login page\u{201D}")
        #expect(n.userInfo == ["squeakAccess": "p1", "squeakAccessKey": "k1"])
    }

    @Test func onlyAnOpenRequestFromSomeoneElseIsANotice() {
        #expect(AccessRequestNotice(request: row(mine: true), pondId: "p1", pondName: "g") == nil)
        #expect(AccessRequestNotice(request: row(state: "allowed"), pondId: "p1", pondName: "g") == nil)
    }

    @Test func aNewRequestNotifiesOnceAndTheFirstReadNotifiesNothing() throws {
        func detail(_ rows: [AccessRequestRow]) -> PondDetail {
            var d = PondDetail(pond: pond, me: PondMe(id: "o", role: .owner, can: PondVerdicts(map: ["approve-start": .allowed])))
            d.requests = rows
            return d
        }
        let none = detail([]), one = detail([row()])
        #expect(AccessRequestNotice.fresh(pond: pond, old: nil, new: one).isEmpty)
        #expect(AccessRequestNotice.fresh(pond: pond, old: none, new: one).map(\.key) == ["k1"])
        #expect(AccessRequestNotice.fresh(pond: pond, old: one, new: one).isEmpty)
    }

    @Test func needsYouCarriesTheRequestForTheOwnerAndWaitingWordsForTheAsker() {
        let owner = PondDashboardNeedsYou.build(rows: [], tasks: [], role: .owner, ownerName: "Sibhi", requests: [row()], can: .daemon(.owner))
        #expect(owner.map(\.kind) == [.accessRequest(key: "k1")])
        #expect(owner.first?.title == "Asha asks to start a Duck" && owner.first?.needsDecision == true)
        #expect(owner.first?.line == "Start a Duck to fix the login page")

        let member = PondDashboardNeedsYou.build(rows: [], tasks: [], role: .member, ownerName: "Sibhi", requests: [row(mine: true)], can: .daemon(.member))
        #expect(member.map(\.kind) == [.accessWaiting(key: "k1")])
        #expect(member.first?.line == "Waiting for Sibhi" && member.first?.needsDecision == false)
        // A Member never gets the Owner's buttons, even if a request of someone else reached their Mac.
        #expect(PondDashboardNeedsYou.build(rows: [], tasks: [], role: .member, ownerName: nil, requests: [row()], can: .daemon(.member)).isEmpty)
    }
}
