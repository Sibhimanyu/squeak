import Foundation
import SqueakMacCore

extension AppModel {
    /// A Duck's row in the sidebar was pressed. With the Room showing the Duck zooms in place into its chat; elsewhere its tab opens as
    /// it always did (`DuckClickRoute` decides).
    func openDuckFromSidebar(_ session: HostSession) {
        if !zoomDuckInRoom(session) { select(session.key) }
    }

    /// Zooms `session`'s Duck in the Room (its card when it holds one, else the bare session). False when the Room is not the page
    /// shown, or the Duck's chat is not on this Mac: the caller opens the tab. Already zoomed on this Duck is a no-op.
    @discardableResult
    func zoomDuckInRoom(_ session: HostSession) -> Bool {
        let shown = screen.shows == .pondPage(.room)
        guard shown, let pondKey = screen.pagePond, let project = PondsModel.shared.native(key: pondKey) else { return false }
        let room = PondRoomStore.shared.model(for: project.id)
        let cards = room.feed.jobs.compactMap(\.card)
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        guard case .zoom(let target) = DuckClickRoute.decide(roomShown: shown, sessionId: sessionId, cards: cards) else { return false }
        if room.zoom.isActive {
            if room.zoom.sessionKey == session.key, room.zoom.phase != .zoomingOut { return true }
            // Another Duck is zoomed: it leaves at once and this one opens.
            room.dismissZoom(app: self)
        }
        switch target {
        case .card(let id):
            guard let card = cards.first(where: { $0.id == id }) else { return false }
            return room.zoomIn(card: card, app: self) != .openChat
        case .session:
            return room.zoomIn(.session, sessionId: sessionId, app: self) != .openChat
        }
    }
}
