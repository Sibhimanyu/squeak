import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Own-Mac ducks, stashed")
struct PondOwnThreadsTests {
    private func shared() -> PondSummary { PondSummary(id: "p", name: "Site", role: .member, gitRemote: "git@x:a/b.git", canStartHere: true) }
    private func mine() -> PondSummary { PondSummary(id: "q", name: "Mine", role: .owner, gitRemote: "git@x:a/b.git", canStartHere: true) }

    @Test("off: a joined pond runs its Ducks on the owner's Mac; my own ponds are unchanged")
    func startsOnOwnerMac() {
        let answered = PondSummary(id: "p", name: "Site", role: .member, canStartHere: true, start: PondStartAnswer(may: true, runsOn: .here, scope: "pond"))
        #expect(answered.start?.runsOn == .here)
        let off = PondOwnThreads.adjusted(answered, ownThreads: false)
        #expect(off.start?.runsOn == .owner && off.start?.may == true)
        #expect(PondOwnThreads.adjusted(mine(), ownThreads: false) == mine())
        #expect(PondOwnThreads.adjusted(shared(), ownThreads: true) == shared())
    }

}
