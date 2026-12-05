import Foundation
@testable import SqueakMacCore

/// `ChatFollowers` over the scripted host: the follows are the real `ChatLive` + `ChatSync`, the streams are the test's own
/// `StreamFeed`s, so what the host writes reaches a chat only when the test delivers it (`deliver`).
@MainActor
final class FollowersRig {
    let clock = ManualClock()
    let host: FakeNativeHost
    let client: NativeHostClient
    let adapter: NativeAdapter
    let cache = ChatTimelineCache()
    let followers: ChatFollowers
    let feeds = FeedList()
    var made = 0

    /// The streams made so far, by chat, newest last.
    final class FeedList: @unchecked Sendable {
        private let lock = NSLock()
        private var all: [(id: String, feed: StreamFeed)] = []
        func add(_ id: String, _ f: StreamFeed) { lock.withLock { all.append((id, f)) } }
        var count: Int { lock.withLock { all.count } }
        func newest(_ id: String) -> StreamFeed? { lock.withLock { all.last { $0.id == id }?.feed } }
    }

    init(chats: [String] = ["c1"]) {
        host = FakeNativeHost(clock: clock)
        for c in chats { host.addChat(c); host.projectTimeline(c) }
        client = NativeHostClient(
            baseURL: URL(string: "http://127.0.0.1:8479")!, transport: host, tokenProvider: { "tok" }, sendRetryDelays: [0, 0])
        adapter = NativeAdapter(host: client)
        followers = ChatFollowers(clock: InstantSleepClock(base: clock), cache: cache)
    }

    func key(_ id: String = "c1") -> SessionKey { SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + id) }

    func make(_ id: String = "c1") -> () -> ChatLive {
        { [self] in
            made += 1
            let session = NativeAdapter.started(NativeSession(id: id))
            let feed = StreamFeed { [host] after, tl in host.replayFrames(id, after: after, timelineAfter: tl) }
            feeds.add(id, feed)
            let sync = ChatSync(
                key: key(id), source: NativeChatSyncSource(adapter: adapter, host: client, session: session),
                clock: InstantSleepClock(base: clock), cache: cache)
            return ChatLive(
                key: key(id), agent: "Claude",
                source: ScriptedLiveSource(inner: NativeChatLiveSource(adapter: adapter, host: client, session: session), feed: feed),
                sync: sync, clock: clock)
        }
    }

    func claim(_ id: String = "c1") -> ChatFollowers.Claim { followers.claim(key(id), make: make(id)) }

    /// Waits until the chat's first page is read and nothing is in flight.
    func settled(_ chat: ChatView) async {
        _ = await waitUntil { chat.sync?.ready == true }
        await chat.sync?.settled()
    }

    /// What the host wrote since the last call reaches the chat's open stream.
    func deliver(_ id: String = "c1") async {
        _ = await waitUntil { self.feeds.newest(id)?.isOpen == true }
        for frame in host.takeStreamed() { feeds.newest(id)?.send(frame) }
    }

    func texts(_ chat: ChatView) -> [String] {
        TimelinePresentation(chat.timeline, details: chat.details, now: clock.now()).messages.map(\.text)
    }

    func seed(_ id: String = "c1") {
        host.user(id, "hello")
        host.say(id, "hi there")
        host.setStatus(id, "idle", turnEnded: true)
        _ = host.takeStreamed()
    }

    /// One more exchange, written by the host and delivered to the chat's stream.
    func exchange(_ id: String = "c1", _ q: String, _ a: String) async {
        host.user(id, q); host.say(id, a)
        host.setStatus(id, "idle", turnEnded: true)
        await deliver(id)
    }
}
