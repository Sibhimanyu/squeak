import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct PondWordsTests {
    private func project(_ id: String, _ name: String) -> NativeProject {
        NativeProject(id: id, name: name, rootPath: "/r/\(name)", defaultBranch: "main")
    }

    @Test func theWordsSayPond() {
        #expect(PondWords.sidebarHeader == "Ponds")
        #expect(PondWords.newPond == "New pond")
        #expect(PondWords.openFolderAsPond == "Open folder as pond\u{2026}")
        #expect(PondWords.breadcrumb("alpha") == "Open alpha\u{2019}s dashboard")
        #expect(PondWords.makePondFirst == PondWords.makePondFirst)
        #expect(DashboardFilter.project("alpha").chipText == "Showing pond alpha")
        #expect(DashboardFilter.workspace(id: "w", name: "main").chipText == "Showing main")
    }

    // Same sentence as the daemon's NO_CLOUD (src/flotilla/service.ts).
    @Test func noCloudMatchesTheDaemonSentence() {
        #expect(PondWords.noCloud == "Connect to the relay before inviting someone to a pond.")
    }

    @Test func inviteRoutesByCloudAndSignIn() {
        #expect(PondInviteStart.decide(cloud: false, linked: true) == .say(PondWords.noCloud))
        #expect(PondInviteStart.decide(cloud: false, linked: false) == .say(PondWords.noCloud))
        #expect(PondInviteStart.decide(cloud: true, linked: false) == .signIn)
        // Signed in to Squeak's cloud with the Mac's own key: no web sign-in sheet, straight to the invite.
        #expect(PondInviteStart.decide(cloud: true, linked: false, hostedReady: true) == .invite)
        #expect(PondInviteStart.decide(cloud: false, linked: false, hostedReady: true) == .say(PondWords.noCloud))
        #expect(PondInviteStart.decide(cloud: true, linked: true) == .invite)
    }

    @Test func aLocalPondDecodes() throws {
        #expect(try PondRowJSON.summary(#"{"id":"a","name":"n","role":"owner","local":true}"#).local)
        #expect(try PondRowJSON.summary(#"{"id":"a","name":"n","role":"owner"}"#).local == false)
    }
}
