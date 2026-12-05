import Foundation
import SqueakMacCore
import SwiftUI

extension AppModel {
    /// Opens a chat from a place that has only its key: a Duck's chat zooms in its Pond's Room (`openDuck`), any other chat
    /// (a Claude Code or Codex add-on session, Other) keeps the plain chat page.
    func openChat(_ key: SessionKey, from entry: String) {
        if let s = session(key), isDuckChat(s) { openDuck(s, from: entry) } else { selectChatPage(key) }
    }

    /// `openChat` under the name call sites that only hold a key read best with: a Duck zooms, a non-Duck chat opens its page.
    func openDuck(_ key: SessionKey, from entry: String) { openChat(key, from: entry) }

    /// A Duck was clicked, anywhere. It is shown one way: zoomed in its OWN Pond's Room, whatever page is on screen (never a tab,
    /// never the page's pond). `DuckOpenRoute` decides (Core, pure): the Pond to go to, the card or the bare session to zoom, whether a
    /// Closed Duck is opened by it, or why it cannot zoom, which is said over the centre and logged. `entry` names the click for the log.
    func openDuck(_ session: HostSession, from entry: String) {
        let route = DuckOpenRoute.decide(duckOpenInputs(session))
        AppLog.timing("duck open from=\(entry) session=\(Self.shortId(session)) route=\(Self.routeWord(route))")
        switch route {
        case .cannot(let refusal):
            AppLog.error("duck open refused from=\(entry) session=\(Self.shortId(session)) why=\(Self.refusalWord(refusal))")
            showDuckOpenNote(refusal.words)
        case .zoom(let pond, _, let navigate, let setsOpen):
            lastWorkspaceSession = session.key
            if setsOpen { setOpen(session, open: true) }
            if navigate {
                showPondRoom(pond)
                zoomWhenRoomIsUp(session, pond: pond, entry: entry)
            } else {
                zoomNow(session, pond: pond, entry: entry)
            }
        }
    }

    /// Everything the route is decided from, read from live state.
    private func duckOpenInputs(_ session: HostSession) -> DuckOpenInputs {
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let pond = PondsModel.shared.key(of: session)
        let project = pond.flatMap { PondsModel.shared.native(key: $0) }
        let cards = project.map { PondRoomStore.shared.model(for: $0.id).feed.jobs.compactMap(\.card) } ?? []
        let isOpen = project.flatMap { p in RoomRosterStore.shared.model(for: p.id).ducks?.first { $0.id == session.duckId }?.isOpen }
        let name = composerDuckName(session)
        let screen = screen
        return DuckOpenInputs(
            sessionId: sessionId, duckName: name.isEmpty ? workbenchTitle(session) : name, duckPond: pond, pondIsNative: project != nil,
            chatOnThisMac: pondDuckSession(sessionId) != nil, isClosed: isOpen == false, cards: cards,
            shownPond: screen.pagePond, roomShown: screen.shows == .pondPage(.room))
    }

    /// The Pond's page, with the Room selected. A tab's item or an open Duck chat never stays over it.
    private func showPondRoom(_ pond: String) {
        // The zoom of the Room that was on screen leaves at once: it belongs to that page.
        if let shown = screen.pagePond, shown != pond, let project = PondsModel.shared.native(key: shown) {
            PondRoomStore.shared.model(for: project.id).dismissZoom(app: self)
        }
        Navigator.shared.deselectItem(pond: pond)
        Navigator.shared.send(.switchTo(.room), pond: pond)
        if case .pondHome(let shown) = location, shown == pond { return }
        openPondHome(pond)
    }

    /// Zooms once the Pond's page is mounted (it mounts the frame after the location changes); a bounded wait on the page's own
    /// mounted flag, not a fixed sleep. A page that never mounts says so instead of doing nothing.
    private func zoomWhenRoomIsUp(_ session: HostSession, pond: String, entry: String) {
        Task { @MainActor [weak self] in
            var frames = 0
            while !PondPanStore.state(for: pond).isMounted, frames < 120 {
                try? await Task.sleep(for: .milliseconds(16))
                frames += 1
            }
            self?.zoomNow(session, pond: pond, entry: entry)
        }
    }

    /// The zoom itself, decided again from live state: the cards may have arrived while the page mounted.
    private func zoomNow(_ session: HostSession, pond: String, entry: String) {
        guard case .zoom(_, let target, _, _) = DuckOpenRoute.decide(duckOpenInputs(session)),
              let project = PondsModel.shared.native(key: pond) else {
            AppLog.error("duck open lost its route from=\(entry) session=\(Self.shortId(session))")
            showDuckOpenNote("\(workbenchTitle(session)) couldn\u{2019}t be opened.")
            return
        }
        let room = PondRoomStore.shared.model(for: project.id)
        if room.zoom.isActive {
            // Already zoomed on this Duck and staying: nothing to do. Another Duck, or this one closing: it leaves at once and this opens.
            if room.zoom.sessionKey == session.key, room.zoom.phase != .zoomingOut { return }
            room.dismissZoom(app: self)
        }
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        let cards = room.feed.jobs.compactMap(\.card)
        let outcome: RoomZoom.Outcome
        switch target {
        case .card(let id):
            if let card = cards.first(where: { $0.id == id }) { outcome = room.zoomIn(card: card, app: self) }
            else { outcome = room.zoomIn(.session, sessionId: sessionId, app: self) }
        case .session:
            outcome = room.zoomIn(.session, sessionId: sessionId, app: self)
        }
        if outcome == .openChat {
            AppLog.error("duck open could not zoom from=\(entry) session=\(Self.shortId(session))")
            showDuckOpenNote(DuckOpenRefusal.notOnThisMac(name: workbenchTitle(session)).words)
        }
    }

    // MARK: Log words (never names or titles)

    private static func shortId(_ s: HostSession) -> String { String((NativeAdapter.nativeId(s) ?? s.key.hostSessionId).prefix(8)) }

    private static func routeWord(_ r: DuckOpenRoute) -> String {
        switch r {
        case .zoom(let pond, let target, let navigate, let setsOpen):
            let t: String
            switch target { case .card: t = "card"; case .session: t = "session" }
            return "zoom pond=\(pond.prefix(8)) target=\(t) navigate=\(navigate) opens=\(setsOpen)"
        case .cannot(let why): return "cannot \(refusalWord(why))"
        }
    }

    private static func refusalWord(_ r: DuckOpenRefusal) -> String {
        switch r {
        case .notOnThisMac: "notOnThisMac"
        case .ownerMacOnly: "ownerMacOnly"
        case .noPond: "noPond"
        }
    }
}

/// The short line over the centre when a Duck click could not zoom (`AppModel.showDuckOpenNote`): it clears itself.
struct DuckOpenNoteToast: ViewModifier {
    @Environment(AppModel.self) private var model

    func body(content: Content) -> some View {
        content.overlay(alignment: .bottom) {
            if let text = model.duckOpenNote {
                Text(verbatim: text).font(Typo.meta).foregroundStyle(Theme.ink)
                    .padding(.horizontal, Space.m).padding(.vertical, 8)
                    .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
                    .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
                    .padding(.bottom, Space.l)
                    .accessibilityLabel(text)
                    .transition(.opacity)
            }
        }
        .animation(Motion.quick, value: model.duckOpenNote)
    }
}
