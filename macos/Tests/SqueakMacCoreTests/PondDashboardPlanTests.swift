import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct PondDashboardPlanTests {
    private func row(_ id: String, _ state: PondThreadState = .finished, at: TimeInterval? = nil, open: Bool = true, needs: Bool = false) -> PondChatRow {
        var r = PondChatRow(id: id, title: id, agent: nil, state: state, mark: nil, lastAt: at.map { Date(timeIntervalSince1970: $0) },
                            local: nil, pondThread: nil, people: [])
        r.isOpen = open
        if needs { r.hostNeedsYou = true }
        return r
    }

    // MARK: Check-work line

    @Test func theDashboardDrawsTheDaemonsCheckWorkLineVerbatimAndNothingWhenAbsent() {
        #expect(PondDashboardHeader.make(.init(role: .owner, checkWorkLine: "No tests found").asDaemon()).checkWorkLine == "No tests found")
        #expect(PondDashboardHeader.make(.init(role: .owner, checkWorkLine: "Ducks can check their work here").asDaemon()).checkWorkLine == "Ducks can check their work here")
        #expect(PondDashboardHeader.make(.init(role: .owner).asDaemon()).checkWorkLine == nil)
        #expect(PondDashboardHeader.make(.init(role: .member, checkWorkLine: "  ").asDaemon()).checkWorkLine == nil)
    }

    // MARK: Header by role

    @Test func putOnGitHubIsGoneOnceItIsAGitPond() {
        let h = PondDashboardHeader.make(.init(role: .owner, isLocal: false, plainFolder: false, people: 3).asDaemon())
        #expect(!h.showsPutOnGitHub)
        #expect(h.showsInvite)
        #expect(h.stateLine == "Shared with 3 people \u{00B7} Live")
    }

    @Test func rolesNeverGetWhatTheyCannotUse() {
        for role in [PondRole.member, .viewer] {
            let h = PondDashboardHeader.make(.init(role: role, isRemote: true).asDaemon())
            #expect(!h.showsInvite && !h.showsPutOnGitHub)
            #expect(!h.menu.map(\.item).contains(.rename) && !h.menu.map(\.item).contains(.delete))
        }
        // A Pond the directory does not know yet cannot be invited to, renamed or deleted.
        let unknown = PondDashboardHeader.make(.init(role: .owner, hasPond: false, plainFolder: true).asDaemon())
        #expect(!unknown.showsInvite)
        #expect(unknown.menu.map(\.item) == [.settings, .notebook])
        #expect(unknown.showsPutOnGitHub)
    }

    // MARK: Avatars

    // MARK: Ducks order

    // MARK: Needs you

}
