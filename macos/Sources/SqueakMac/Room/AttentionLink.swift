import AppKit
import Foundation
import SqueakMacCore

/// The app's one link to the daemon's Attention: it reports what is on screen (Room, a Duck's thread, an open chat) through one
/// `ScreenReporter`, hands the answers to the `AttentionStore`, and reads the Ponds' views from the unread route on the moments
/// that can change them (launch, the app coming forward, a Room stream's mention frame), never on a timer. It decides nothing:
/// what is read, unread, new or marked is the daemon's, drawn from `AttentionStore` and `WorkStore`.
@MainActor
final class AttentionLink {
    static let shared = AttentionLink()

    private var reporter: ScreenReporter?
    private var host: NativeHostClient?
    private var chatScope: AttentionScope?
    private var refreshing = false

    /// Starts reporting to this host. Demo and capture runs never call it, so they report nothing.
    func configure(host: NativeHostClient) {
        guard reporter == nil else { return }
        self.host = host
        reporter = ScreenReporter(port: host, onViews: { AttentionStore.shared.apply(screen: $0) })
        AttentionStore.shared.onMarkRead = { [weak self] scope in self?.markRead(scope) }
        AttentionStore.shared.onMarkUnread = { [weak self] scope in self?.markUnread(scope) }
    }

    /// "Mark as unread": the daemon moves the marker and answers the view (the stream says the same); nothing is held here.
    private func markUnread(_ scope: AttentionScope) {
        guard let host else { return }
        Task { if let views = try? await host.markUnread(scope: scope) { AttentionStore.shared.apply(authoritative: views) } }
    }

    /// A Pond's Room is on screen (window visible, nothing laid over it, the Room the shown page) with its newest seq in view or not.
    func room(_ projectId: String, through: Int, atBottom: Bool) {
        reporter?.settle(.pond(projectId), through: through, atBottom: atBottom)
    }

    /// Whether this Pond's Room is on screen at this moment (the mention notice does not fire for a Room being read).
    func isShowing(pond projectId: String) -> Bool {
        reporter?.current.contains { $0.scope == .pond(projectId) } ?? false
    }

    func roomLeft(_ projectId: String) { reporter?.disappear(.pond(projectId)) }

    /// A Duck's thread panel is open in a window that is on screen.
    func thread(_ duckId: String, through: Int, atBottom: Bool) {
        reporter?.settle(.thread(duckId), through: through, atBottom: atBottom)
    }

    func threadLeft(_ duckId: String) { reporter?.disappear(.thread(duckId)) }

    /// The chat in front changed, or its bottom came into or went out of view. `nil`: no Squeak chat is on screen.
    func chatOnScreen(_ sessionId: String?, atBottom: Bool, through: Int?) {
        let scope = sessionId.map(AttentionScope.chat)
        if let old = chatScope, old != scope { reporter?.disappear(old) }
        chatScope = scope
        guard let scope else { return }
        let seen = AttentionStore.shared.view(scope)?.latestSeq ?? 0
        reporter?.settle(scope, through: max(through ?? 0, seen), atBottom: atBottom)
    }

    /// "Mark as read" on a chat row: one report of it at its newest end, gone again at once.
    private func markRead(_ scope: AttentionScope) {
        guard let reporter else { return }
        let latest = AttentionStore.shared.view(scope)?.latestSeq ?? 0
        let wasShown = reporter.current.contains { $0.scope == scope }
        reporter.settle(scope, through: latest, atBottom: true)
        if !wasShown { Task { await reporter.flush(); reporter.disappear(scope) } }
    }

    /// Nothing is on screen (the app is quitting or the window closed): ends what the daemon thinks this Mac shows.
    func clear() async {
        reporter?.clear()
        await reporter?.flush()
    }

    /// Reads every Pond's view from the unread route and posts a mention's notice once (`RoomMentionNotice`).
    func refresh(pondName: (String) -> String, pondId: (String) -> String?, notificationsOn: Bool, post: (PondNote) -> Void) async {
        guard let host, !refreshing else { return }
        refreshing = true
        defer { refreshing = false }
        let client = RoomClient(host: host)
        guard let all = try? await client.unreadAll() else { return }
        AttentionStore.shared.apply(unread: all)
        for s in all {
            let plan = RoomMentionNotice.plan(s, pondName: pondName(s.projectId), pondId: pondId(s.projectId), lookingAtRoom: isShowing(pond: s.projectId), notificationsOn: notificationsOn)
            if let note = plan.note { post(note) }
            if let seq = plan.record { try? await client.markNotified(project: s.projectId, upTo: seq) }
        }
    }
}

extension AppModel {
    /// The sidebar's marks come from the always-on stream (`snapshot` and `attention` frames), not from here. This reads the unread route
    /// only for what the stream does not carry: a mention's notice, at launch and when a Pond's view says a mention arrived. No timer and
    /// no re-read when the app comes forward.
    func watchRoomUnread() async {
        let link = AttentionLink.shared
        link.configure(host: nativeHost)
        let ponds = PondsModel.shared
        let refresh: @MainActor () async -> Void = { [weak self] in
            await link.refresh(
                pondName: { ponds.name(key: ponds.key(forProject: $0)) },
                pondId: { ponds.pond(key: ponds.key(forProject: $0))?.id },
                notificationsOn: self?.settings.notificationsEnabled ?? false,
                post: { Notifier.shared.postPond($0) })
        }
        AttentionStore.shared.onMention = { _ in Task { await refresh() } }
        await refresh()
    }
}
