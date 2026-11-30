import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Own-Mac ducks, stashed")
struct PondOwnThreadsTests {
    private func shared() -> PondSummary { PondSummary(id: "p", name: "Site", role: .member, gitRemote: "git@x:a/b.git", canStartHere: true) }
    private func mine() -> PondSummary { PondSummary(id: "q", name: "Mine", role: .owner, gitRemote: "git@x:a/b.git", canStartHere: true) }

    @Test("an older host that says nothing keeps the mode; the daemon's word wins")
    func hostWord() throws {
        #expect(PondOwnThreads.enabled(nil))
        #expect(!PondOwnThreads.enabled(false))
        let off = try JSONDecoder().decode(PondDirectory.self, from: Data(#"{"schema":1,"ponds":[],"pondOwnThreads":false}"#.utf8))
        #expect(off.pondOwnThreads == false)
        let old = try JSONDecoder().decode(PondDirectory.self, from: Data(#"{"schema":1,"ponds":[]}"#.utf8))
        #expect(old.pondOwnThreads == nil)
    }

    @Test("off: a joined pond runs its Ducks on the owner's Mac; my own ponds are unchanged")
    func startsOnOwnerMac() {
        let answered = PondSummary(id: "p", name: "Site", role: .member, canStartHere: true, start: PondStartAnswer(may: true, runsOn: .here, scope: "pond"))
        #expect(answered.startAnswer.runsOn == .here)
        let off = PondOwnThreads.adjusted(answered, ownThreads: false)
        #expect(off.startAnswer.runsOn == .owner && off.startAnswer.may)
        #expect(PondOwnThreads.adjusted(mine(), ownThreads: false) == mine())
        #expect(PondOwnThreads.adjusted(shared(), ownThreads: true) == shared())
    }

    @Test("off: no Powered-by mark")
    func hidesTheMark() {
        #expect(PondOwnThreads.poweredBy(nest: "Aarav-mac", ownThreads: false) == nil)
        #expect(PondOwnThreads.poweredBy(nest: "Aarav-mac", ownThreads: true) == "on Aarav-mac")
    }
}
