import Foundation
import Observation

/// Who follows which open chat. A chat can be on screen in several places at once (the workbench under a page, the Room's
/// zoom layer, a docked panel), and each place used to start a follow of its own into one shared slot: the newest took the
/// slot, the others went on unheard, and when it left it closed the follow the others were still showing. Here a chat has
/// exactly one `ChatLive`, run by this owner (never by a view's task), shared by every place that claims the chat:
///
///  - a claim counts; the follow ends only when the last claim is released, and a release never touches another claim's;
///  - a follow that ended while a claim still holds the chat (closed, or its run returned) is started again, after a pause;
///  - following one chat never ends another's: only its own claims do.
///
/// What a claim gives back is the chat's one `ChatView` (`claim.chat`): the same object for every claim of the chat and
/// across a restart of the follow, which is rebound in place; changes from an older run are dropped there.
@MainActor @Observable
public final class ChatFollowers {
    public static let restartAfter = Duration.seconds(1)

    private final class Entry {
        var live: ChatLive
        let chat: ChatView
        var claims: Set<UUID> = []
        var make: () -> ChatLive
        var effect: @MainActor (ChatLive.Change) -> Void
        var task: Task<Void, Never>?
        /// Held with nothing behind it (a demo run): no follow starts, none restarts.
        var isStatic = false
        init(live: ChatLive, chat: ChatView, make: @escaping () -> ChatLive, effect: @escaping @MainActor (ChatLive.Change) -> Void) {
            self.live = live; self.chat = chat; self.make = make; self.effect = effect
        }
    }

    /// One place's hold on a chat. `release()` it once (more are ignored); the last release ends the chat's follow.
    @MainActor
    public final class Claim {
        public let key: SessionKey
        /// The chat's shared view; the same instance for every claim of it.
        public let chat: ChatView
        /// A follow was made for this claim (it was the first, or the last one had ended).
        public let fresh: Bool
        fileprivate let id = UUID()
        private weak var owner: ChatFollowers?

        fileprivate init(key: SessionKey, chat: ChatView, fresh: Bool, owner: ChatFollowers) {
            self.key = key; self.chat = chat; self.fresh = fresh; self.owner = owner
        }

        public func release() { owner?.release(self) }
    }

    @ObservationIgnored private var entries: [SessionKey: Entry] = [:]
    /// Tracked: changes when a chat gains its first claim or loses its last, so a reader of `self[key]` redraws.
    private var held: Set<SessionKey> = []
    /// What this Mac last held of each chat's log, so a chat opens painted and the stream only catches up.
    @ObservationIgnored public let cache: ChatTimelineCache
    @ObservationIgnored private let clock: any BrokerClock
    @ObservationIgnored private let log: @Sendable (String) -> Void

    public init(
        clock: any BrokerClock = SystemBrokerClock(), cache: ChatTimelineCache = ChatTimelineCache(),
        log: @escaping @Sendable (String) -> Void = { _ in }
    ) {
        self.clock = clock; self.cache = cache; self.log = log
    }

    /// The chat's shared view, while any place holds the chat; nil otherwise.
    public subscript(key: SessionKey) -> ChatView? {
        guard held.contains(key) else { return nil }
        return entries[key]?.chat
    }

    /// The timeline a chat shows: its view's while it is held, else what this Mac last held of it (the first frame).
    public func timeline(for key: SessionKey) -> TurnTimeline {
        self[key]?.timeline ?? cache[key] ?? TurnTimeline()
    }

    /// The running follow of `key`, if any place holds the chat.
    public func live(for key: SessionKey) -> ChatLive? {
        guard let e = entries[key], !e.live.isClosed else { return nil }
        return e.live
    }

    public func claimCount(for key: SessionKey) -> Int { entries[key]?.claims.count ?? 0 }

    /// How many chats are followed right now.
    public var followedCount: Int { entries.count }

    /// Takes a hold on `key`. The chat's follow is made with `make` (and run here) when there is none or the last one ended;
    /// otherwise the running one is shared and `make` is not called. `effect` hears every change of the follow the view
    /// accepted (the app mirrors the timeline and acts on the broker nudges from it); it is the newest claim's.
    public func claim(
        _ key: SessionKey, effect: @escaping @MainActor (ChatLive.Change) -> Void = { _ in }, make: @escaping () -> ChatLive
    ) -> Claim {
        var fresh = false
        let entry: Entry
        if let e = entries[key] {
            entry = e
            e.make = make
            e.effect = effect
            if e.live.isClosed, !e.isStatic { restart(e, key); fresh = true }
        } else {
            let live = make()
            entry = Entry(live: live, chat: ChatView(key: key, timeline: live.sync.timeline), make: make, effect: effect)
            entries[key] = entry
            held.insert(key)
            wire(entry)
            start(entry, key)
            fresh = true
        }
        let claim = Claim(key: key, chat: entry.chat, fresh: fresh, owner: self)
        entry.claims.insert(claim.id)
        log("chat claim \(Self.tag(key)) live=\(Self.tag(entry.live)) refs=\(entry.claims.count) fresh=\(fresh)")
        return claim
    }

    /// A hold on a chat that has nothing behind it, for a demo run: its view shows `info` and `card`, no follow ever runs.
    public func claimStatic(_ key: SessionKey, info: NativeSession?, card: NativeCard?, make: @escaping () -> ChatLive) -> Claim {
        if let e = entries[key] {
            let claim = Claim(key: key, chat: e.chat, fresh: false, owner: self)
            e.claims.insert(claim.id)
            return claim
        }
        let entry = Entry(live: make(), chat: ChatView(key: key, timeline: TurnTimeline()), make: make, effect: { _ in })
        entry.isStatic = true
        entry.chat.seed(info: info, card: card)
        entries[key] = entry
        held.insert(key)
        let claim = Claim(key: key, chat: entry.chat, fresh: true, owner: self)
        entry.claims.insert(claim.id)
        return claim
    }

    /// Gives a hold back. The last one out ends the chat's follow.
    private func release(_ claim: Claim) {
        guard let e = entries[claim.key], e.claims.remove(claim.id) != nil else { return }
        log("chat release \(Self.tag(claim.key)) live=\(Self.tag(e.live)) refs=\(e.claims.count)")
        guard e.claims.isEmpty else { return }
        entries[claim.key] = nil
        held.remove(claim.key)
        e.task?.cancel()
        e.live.close()
    }

    /// Binds the entry's current follow to the chat's view; what it says reaches the view only while it is the current run.
    private func wire(_ e: Entry) {
        let run = e.chat.bind(e.live)
        e.live.onChange = { [weak chat = e.chat, weak live = e.live, weak e] change in
            guard let chat, let live, chat.apply(change, of: live, run: run) else { return }
            e?.effect(change)
        }
    }

    private func start(_ e: Entry, _ key: SessionKey) {
        let live = e.live
        e.task = Task { [weak self, weak e] in
            await live.run()
            // The follow ended by itself (not released): it is made again while anyone still holds the chat.
            guard let self, let e, self.entries[key] === e, e.live === live, !e.claims.isEmpty, !Task.isCancelled else { return }
            self.log("chat follow ended \(Self.tag(key)) live=\(Self.tag(live)) refs=\(e.claims.count)")
            try? await self.clock.sleep(for: Self.restartAfter)
            guard self.entries[key] === e, e.live === live, !e.claims.isEmpty, !Task.isCancelled else { return }
            self.restart(e, key)
        }
    }

    private func restart(_ e: Entry, _ key: SessionKey) {
        e.task?.cancel()
        e.live.close()
        e.live = e.make()
        wire(e)
        log("chat follow restarted \(Self.tag(key)) live=\(Self.tag(e.live))")
        start(e, key)
    }

    // MARK: Words for the log

    /// A short stable name for a follow, so lines about the same one can be matched.
    public static func tag(_ live: ChatLive) -> String { "#" + String(UInt(bitPattern: ObjectIdentifier(live).hashValue) % 0xFFFF, radix: 16) }
    static func tag(_ key: SessionKey) -> String { String(key.hostSessionId.suffix(8)) }
}
