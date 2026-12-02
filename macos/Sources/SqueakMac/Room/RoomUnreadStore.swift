import Foundation
import SqueakMacCore

/// 19.7 (flag `roomPostThreads`): every Pond's unread count and mention for the sidebar, and the once-only mention notice. The
/// daemon holds the person's markers and counts (`GET /native/room/unread`); this asks, remembers the answer and posts the
/// notice `RoomMentionNotice` plans. A host without the route (or with the flag off) answers nothing, so nothing here shows.
@MainActor @Observable
final class RoomUnreadStore {
    static let shared = RoomUnreadStore()
    private(set) var states: [String: RoomReadState] = [:]
    @ObservationIgnored private var running = false
    /// The Ponds whose Room is on screen right now (window visible, Room the shown page): set by the Room itself.
    @ObservationIgnored private var reading: Set<String> = []

    func setReading(_ projectId: String, _ on: Bool) {
        if on { reading.insert(projectId) } else { reading.remove(projectId) }
    }
    func isReading(_ projectId: String) -> Bool { reading.contains(projectId) }

    /// The sidebar's mark for a Pond (by project id); nil at zero.
    func mark(projectId: String?) -> RoomReadRules.PondMark? {
        guard let projectId, let s = states[projectId] else { return nil }
        return RoomReadRules.pondMark(unread: s.unread, mentions: s.mentions)
    }

    /// Reads the host's answer now. `lookingAt` names the Pond whose Room is on screen (its mention is read, not notified);
    /// `post` shows a notification.
    func refresh(host: NativeHostClient, lookingAt: (String) -> Bool, pondName: (String) -> String, pondId: (String) -> String?, notificationsOn: Bool, post: (PondNote) -> Void) async {
        let client = RoomClient(host: host)
        guard let all = try? await client.unreadAll() else { return }
        states = Dictionary(all.map { ($0.projectId, $0) }, uniquingKeysWith: { a, _ in a })
        for s in all {
            let plan = RoomMentionNotice.plan(s, pondName: pondName(s.projectId), pondId: pondId(s.projectId), lookingAtRoom: lookingAt(s.projectId), notificationsOn: notificationsOn)
            if let note = plan.note { post(note) }
            if let seq = plan.record { try? await client.markNotified(project: s.projectId, upTo: seq) }
        }
    }

    /// Polls until cancelled (the daemon has no push for this yet). One loop at a time.
    func run(host: NativeHostClient, every: Duration = .seconds(15), lookingAt: @escaping (String) -> Bool, pondName: @escaping (String) -> String, pondId: @escaping (String) -> String?, notificationsOn: @escaping () -> Bool, post: @escaping (PondNote) -> Void) async {
        guard !running else { return }
        running = true
        defer { running = false }
        while !Task.isCancelled {
            await refresh(host: host, lookingAt: lookingAt, pondName: pondName, pondId: pondId, notificationsOn: notificationsOn(), post: post)
            try? await Task.sleep(for: every)
        }
    }

    /// A Room just wrote its marker: the count for that Pond is what the Room says, without waiting for the next poll.
    func noteRead(projectId: String, upTo seq: Int) {
        guard var s = states[projectId] else { return }
        guard s.readUpTo.map({ seq > $0 }) ?? true else { return }
        s.readUpTo = seq
        if seq >= s.latestSeq { s.unread = 0; s.mentions = 0; s.mention = nil }
        states[projectId] = s
    }
}

extension AppModel {
    /// Keeps the sidebar's Room counts fresh and posts a mention's notice once (`RoomMentionNotice`). Runs for the life of the app.
    func watchRoomUnread() async {
        let ponds = PondsModel.shared
        await RoomUnreadStore.shared.run(
            host: nativeHost,
            lookingAt: { RoomUnreadStore.shared.isReading($0) },
            pondName: { ponds.name(key: ponds.key(forProject: $0)) },
            pondId: { ponds.pond(key: ponds.key(forProject: $0))?.id },
            notificationsOn: { [weak self] in self?.settings.notificationsEnabled ?? false },
            post: { Notifier.shared.postPond($0) })
    }
}
