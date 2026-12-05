import Foundation
import Testing
@testable import SqueakMacCore

/// `ChatFollowers`: one follow per chat however many places show it. The places are the workbench under a page, the Room's
/// zoom layer and a docked panel; the host is the scripted fake, the follow the real `ChatLive` + `ChatSync`.
@MainActor @Suite struct ChatFollowersTests {
    @MainActor private final class Rig {
        let clock = ManualClock()
        let host: FakeNativeHost
        let client: NativeHostClient
        let adapter: NativeAdapter
        let cache = ChatTimelineCache()
        let followers: ChatFollowers
        let feeds = FeedList()
        var made = 0
        var published: [ChatLive.Change] = []

        final class FeedList: @unchecked Sendable {
            private let lock = NSLock()
            private var all: [StreamFeed] = []
            func add(_ f: StreamFeed) { lock.withLock { all.append(f) } }
            var count: Int { lock.withLock { all.count } }
        }

        init(chats: [String] = ["c1"]) {
            host = FakeNativeHost(clock: clock)
            for c in chats { host.addChat(c); host.projectTimeline(c) }
            client = NativeHostClient(
                baseURL: URL(string: "http://127.0.0.1:8479")!, transport: host, tokenProvider: { "tok" }, sendRetryDelays: [0, 0])
            adapter = NativeAdapter(host: client)
            followers = ChatFollowers(clock: InstantSleepClock(base: clock))
        }

        func key(_ id: String = "c1") -> SessionKey { SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + id) }

        func make(_ id: String = "c1") -> () -> ChatLive {
            { [self] in
                made += 1
                let session = NativeAdapter.started(NativeSession(id: id))
                let feed = StreamFeed { [host] after, tl in host.replayFrames(id, after: after, timelineAfter: tl) }
                feeds.add(feed)
                let sync = ChatSync(
                    key: key(id), source: NativeChatSyncSource(adapter: adapter, host: client, session: session),
                    clock: InstantSleepClock(base: clock), cache: cache)
                return ChatLive(
                    key: key(id), agent: "Claude",
                    source: ScriptedLiveSource(inner: NativeChatLiveSource(adapter: adapter, host: client, session: session), feed: feed),
                    sync: sync, clock: clock)
            }
        }

        func settled(_ live: ChatLive) async {
            _ = await waitUntil { live.sync.ready }
            await live.sync.settled()
        }
    }

    private func seed(_ r: Rig, _ id: String = "c1") {
        r.host.user(id, "hello")
        r.host.say(id, "hi there")
        r.host.setStatus(id, "idle", turnEnded: true)
        _ = r.host.takeStreamed()
    }

    @Test func threeMountsShareOneFollowAndOneLeavingEndsNothing() async {
        let r = Rig(); seed(r)
        let workbench = r.followers.claim(r.key(), make: r.make())
        let zoom = r.followers.claim(r.key(), make: r.make())
        let dock = r.followers.claim(r.key(), make: r.make())
        #expect(r.made == 1 && workbench.fresh && !zoom.fresh && !dock.fresh)
        #expect(workbench.live === zoom.live && zoom.live === dock.live)
        await r.settled(workbench.live)
        #expect(workbench.live.sync.presentation(now: r.clock.now()).messages.map(\.text) == ["hello", "hi there"])

        r.followers.release(zoom.claim)
        #expect(!workbench.live.isClosed && r.followers.live(for: r.key()) === workbench.live)
        r.followers.release(zoom.claim)  // twice: ignored
        #expect(r.followers.claimCount(for: r.key()) == 2)
        r.followers.release(dock.claim)
        #expect(!workbench.live.isClosed)
        r.followers.release(workbench.claim)
        #expect(workbench.live.isClosed && r.followers.live(for: r.key()) == nil && r.followers.followedCount == 0)
    }

    @Test func zoomInZoomOutThenTheSameChatOpensInATab() async {
        let r = Rig(); seed(r)
        // The workbench holds the chat under the Room; the zoom layer claims it, leaves; the tab opens it.
        let under = r.followers.claim(r.key(), make: r.make())
        await r.settled(under.live)
        let zoom = r.followers.claim(r.key(), make: r.make())
        r.followers.release(zoom.claim)
        #expect(!under.live.isClosed)
        // The host writes while the zoom is gone: the one follow still gets it.
        r.host.user("c1", "again"); r.host.say("c1", "done")
        r.host.setStatus("c1", "idle", turnEnded: true)
        let frames = r.host.takeStreamed()
        #expect(!frames.isEmpty)
        let tab = r.followers.claim(r.key(), make: r.make())
        #expect(!tab.fresh && tab.live === under.live && r.made == 1)
        #expect(under.live.sync.ready)
        r.followers.release(tab.claim)
        #expect(!under.live.isClosed)
    }

    @Test func aClosedFollowIsStartedAgainWhileAMountStillHoldsTheChat() async {
        let r = Rig(); seed(r)
        let mount = r.followers.claim(r.key(), make: r.make())
        await r.settled(mount.live)
        mount.live.close()  // something ended it (the old restoreTimeline did exactly this)
        #expect(r.followers.live(for: r.key()) == nil)
        // The owner makes another by itself, after its pause.
        #expect(await waitUntil { r.made == 2 })
        let again = r.followers.live(for: r.key())
        #expect(await waitUntil { r.followers.live(for: r.key()) != nil })
        #expect(again !== mount.live || r.followers.live(for: r.key()) !== mount.live)
        let live = r.followers.live(for: r.key())!
        await r.settled(live)
        #expect(live.sync.presentation(now: r.clock.now()).messages.map(\.text) == ["hello", "hi there"])
        // A claim made while it was closed shares the new one.
        let late = r.followers.claim(r.key(), make: r.make())
        #expect(late.live === live && r.made == 2)
        r.followers.release(late.claim); r.followers.release(mount.claim)
        #expect(live.isClosed)
    }

    @Test func aClaimOnAClosedFollowMakesANewOneAtOnce() async {
        let r = Rig(); seed(r)
        let a = r.followers.claim(r.key(), make: r.make())
        await r.settled(a.live)
        a.live.close()
        let b = r.followers.claim(r.key(), make: r.make())
        #expect(b.fresh && b.live !== a.live && !b.live.isClosed)
        r.followers.release(a.claim); r.followers.release(b.claim)
        #expect(r.followers.followedCount == 0)
    }

    @Test func followingAnotherChatNeverEndsThisOne() async {
        let r = Rig(chats: ["c1", "c2"]); seed(r, "c1"); seed(r, "c2")
        // A sidebar Duck click from the Room page while c1 is mounted hidden under it: c2 opens, c1 stays followed.
        let hidden = r.followers.claim(r.key("c1"), make: r.make("c1"))
        await r.settled(hidden.live)
        let opened = r.followers.claim(r.key("c2"), make: r.make("c2"))
        await r.settled(opened.live)
        #expect(!hidden.live.isClosed && r.followers.live(for: r.key("c1")) === hidden.live)
        #expect(hidden.live.sync.presentation(now: r.clock.now()).messages.count == 2)
        r.followers.release(opened.claim)
        #expect(!hidden.live.isClosed && opened.live.isClosed)
        // Coming back to c1 shares what is already followed: no new read of the log.
        let reads = r.host.log.filter { $0 == "GET /native/sessions/c1/timeline" }.count
        let back = r.followers.claim(r.key("c1"), make: r.make("c1"))
        #expect(!back.fresh && back.live === hidden.live)
        #expect(r.host.log.filter { $0 == "GET /native/sessions/c1/timeline" }.count == reads)
        r.followers.release(back.claim); r.followers.release(hidden.claim)
    }

    @Test func aSidebarClickWhileTheChatIsMountedHiddenKeepsItsFeedLive() async {
        let r = Rig(); seed(r)
        let hidden = r.followers.claim(r.key(), make: r.make())
        await r.settled(hidden.live)
        // The click mounts the chat's tab (a second mount) and the hidden one unmounts in the same beat.
        let tab = r.followers.claim(r.key(), make: r.make())
        r.followers.release(hidden.claim)
        #expect(!tab.live.isClosed && r.made == 1)
        // Something the host writes after that still reaches the follow.
        r.host.user("c1", "next")
        for f in r.host.takeStreamed() { _ = f }
        #expect(tab.live.sync.ready && tab.live.sync.timeline.turns.count == 1)
        r.followers.release(tab.claim)
    }
}
