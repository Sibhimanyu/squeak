import Foundation

/// Who follows which open chat. A chat can be on screen in several places at once (the workbench under a page, the Room's
/// zoom layer, a docked panel), and each place used to start a follow of its own into one shared slot: the newest took the
/// slot, the others went on unheard, and when it left it closed the follow the others were still showing. Here a chat has
/// exactly one `ChatLive`, run by this owner (never by a view's task), shared by every place that claims the chat:
///
///  - a claim counts; the follow ends only when the last claim is released, and a release never touches another claim's;
///  - a follow that ended while a claim still holds the chat (closed, or its run returned) is started again, after a pause;
///  - following one chat never ends another's: only its own claims do.
@MainActor
public final class ChatFollowers {
    /// One place's hold on a chat. Release it exactly once (more are ignored).
    public struct Claim: Hashable, Sendable {
        public let key: SessionKey
        let id: UUID
    }

    public static let restartAfter = Duration.seconds(1)

    private final class Entry {
        var live: ChatLive
        var claims: Set<UUID> = []
        var make: () -> ChatLive
        var task: Task<Void, Never>?
        init(live: ChatLive, make: @escaping () -> ChatLive) { self.live = live; self.make = make }
    }

    private var entries: [SessionKey: Entry] = [:]
    private let clock: any BrokerClock
    private let log: @Sendable (String) -> Void

    public init(clock: any BrokerClock = SystemBrokerClock(), log: @escaping @Sendable (String) -> Void = { _ in }) {
        self.clock = clock; self.log = log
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
    /// otherwise the running one is shared and `make` is not called. `fresh`: a follow was made for this claim.
    public func claim(_ key: SessionKey, make: @escaping () -> ChatLive) -> (claim: Claim, live: ChatLive, fresh: Bool) {
        let claim = Claim(key: key, id: UUID())
        var fresh = false
        let entry: Entry
        if let e = entries[key] {
            entry = e
            e.make = make
            if e.live.isClosed { restart(e, key) ; fresh = true }
        } else {
            entry = Entry(live: make(), make: make)
            entries[key] = entry
            start(entry, key)
            fresh = true
        }
        entry.claims.insert(claim.id)
        log("chat claim \(Self.tag(key)) live=\(Self.tag(entry.live)) refs=\(entry.claims.count) fresh=\(fresh)")
        return (claim, entry.live, fresh)
    }

    /// Gives a hold back. The last one out ends the chat's follow.
    public func release(_ claim: Claim) {
        guard let e = entries[claim.key], e.claims.remove(claim.id) != nil else { return }
        log("chat release \(Self.tag(claim.key)) live=\(Self.tag(e.live)) refs=\(e.claims.count)")
        guard e.claims.isEmpty else { return }
        entries[claim.key] = nil
        e.task?.cancel()
        e.live.close()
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
        log("chat follow restarted \(Self.tag(key)) live=\(Self.tag(e.live))")
        start(e, key)
    }

    // MARK: Words for the log

    /// A short stable name for a follow, so lines about the same one can be matched.
    public static func tag(_ live: ChatLive) -> String { "#" + String(UInt(bitPattern: ObjectIdentifier(live).hashValue) % 0xFFFF, radix: 16) }
    static func tag(_ key: SessionKey) -> String { String(key.hostSessionId.suffix(8)) }
}
