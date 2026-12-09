import Testing
@testable import SqueakMacCore

/// First launch for someone who came from an invitation (docs/spec.md "Invited without Squeak: the invite page is the welcome"):
/// sign in, then the Invitations, before any other setup; the rest waits until they make a Pond of their own.
@Suite struct InvitedFirstTests {
    private func flow(
        signedIn: Bool = false, invitations: Int = 0, own: Int = 0, joined: Int = 0,
        service: SetupServiceFact = .notInstalled, progress: SetupProgress = SetupProgress()
    ) -> SetupFlow {
        SetupFlow(
            SetupFlowFacts(setup: SetupFacts(service: service), signedIn: signedIn,
                           pendingInvitations: invitations, ownPonds: own, joinedPonds: joined),
            progress: progress)
    }

    @Test func aSignedOutFirstLaunchGoesToSignInBeforeAnythingElse() {
        let f = flow()
        #expect(f.entry == .signIn)
        #expect(f.startStage == .account)
        #expect(!f.setupWaits)
    }

    @Test func theOrderIsSignInThenInvitationsThenSetup() {
        var seen: [SetupEntry] = []
        seen.append(flow().entry)
        seen.append(flow(signedIn: true, invitations: 1).entry)
        seen.append(flow(signedIn: true, invitations: 1, own: 1).entry)
        #expect(seen == [.signIn, .invitations, .setup])
    }
}
