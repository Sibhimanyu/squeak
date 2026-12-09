import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PondPolishTests {
    private func defaults() -> UserDefaults {
        let name = "pond-polish-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: next steps

    private func steps(dismissed: Bool = false, canStart: Bool = true, ducks: Bool = false, invite: Bool = true, members: Int = 1, folder: Bool = true, remote: Bool = false) -> PondNextSteps.Steps? {
        PondNextSteps.steps(dismissed: dismissed, canStartDuck: canStart, hasDucks: ducks, canInvite: invite, memberCount: members, plainFolder: folder, isRemote: remote)
    }

    @Test func aNewFolderPondOffersAllThree() {
        #expect(steps() == .init(startDuck: true, invite: true, gitHub: true))
    }

    @Test func aGitPondNeverOffersGitHub() {
        #expect(steps(folder: false)?.gitHub == false)
    }

    @Test func dismissedNeverShowsAgain() {
        #expect(steps(dismissed: true) == nil)
    }

    // MARK: GitHub line

    // MARK: Make task

    private func message(_ id: String, kind: RoomMessageAuthor.Kind, can: Bool) -> RoomMessage {
        RoomMessage(id: id, at: 1, author: RoomMessageAuthor(kind: kind, key: kind == .duck ? "d" : "p", name: "x"), parts: [], postId: "post-" + id, canMakeTask: can)
    }

    private func group(_ messages: [RoomMessage]) -> RoomItem {
        .group(RoomMessageGroup(author: messages[0].author, messages: messages))
    }

    // MARK: words

    // MARK: clone

}
