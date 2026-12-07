import Foundation
import Testing
@testable import SqueakMacCore

/// Which chat is on screen, and when it counts as read at the bottom. What is read is the daemon's (Attention): this only decides
/// what the Mac reports as on screen.
@Suite struct ChatLookTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func duck(_ id: String, ended: TimeInterval) -> HostSession {
        var s = HostSession(key: SessionKey(provider: "squeak", workspaceId: nil, hostSessionId: id), title: id, repoName: "r", branch: nil, cwd: "/w/r/\(id)",
                            agent: "claude", state: .finished, lastActivityAt: t0.addingTimeInterval(ended), alive: true)
        s.lastTurnEndedAt = t0.addingTimeInterval(ended)
        return s.asTheDaemonWouldSay()
    }

    /// A chat's id as the lists see it.
    func id(_ s: String) -> String { duck(s, ended: 0).key.stringValue }

    func screen(_ chat: String?, key: Bool = true, bottom: Bool = true, item: Bool = false) -> ChatLook {
        ChatLook.make(locationChat: chat.map(id), loadedChat: chat.map(id), centreItemOpen: item, windowOnScreen: true, windowKey: key, nearBottom: bottom)
    }

    @Test func aWindowThatIsNotKeyIsNotLookingAtTheChat() {
        #expect(!screen("a", key: false).isLookingAt(id("a")))
        #expect(!screen("a", key: false).reads(id("a")))
        #expect(screen("a", key: false).visibleChat == nil)
    }

    @Test func aPageOrAnItemTabOverTheChatIsNotLookingAtIt() {
        // A pond page: the location is not the chat, though the chat is still loaded underneath.
        let page = ChatLook.make(locationChat: nil, loadedChat: id("a"), centreItemOpen: false, windowOnScreen: true, windowKey: true, nearBottom: true)
        #expect(page.visibleChat == nil)
        #expect(screen("a", item: true).visibleChat == nil)
        #expect(screen("a").visibleChat == id("a"))
        let hidden = ChatLook.make(locationChat: id("a"), loadedChat: id("a"), centreItemOpen: false, windowOnScreen: false, windowKey: true, nearBottom: true)
        #expect(hidden.visibleChat == nil)
    }

    @Test func noNotificationForTheVisibleChatOnly() {
        #expect(screen("a").isLookingAt(id("a")))
        #expect(!screen("a").isLookingAt(id("b")))
        // Scrolled up is still looking: no banner, though a new turn is not yet read.
        #expect(screen("a", bottom: false).isLookingAt(id("a")))
        #expect(!screen("a", bottom: false).reads(id("a")))
        #expect(screen("a").reads(id("a")))
    }
}
