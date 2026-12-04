import Foundation
import SqueakMacCore

extension AppModel {
    /// A Duck's row in the sidebar was pressed. With the Room showing and that Duck holding a card in it, the card zooms into its chat;
    /// otherwise the Duck's tab opens as it always did (`DuckClickRoute` decides).
    func openDuckFromSidebar(_ session: HostSession) {
        let shown = screen.shows == .pondPage(.room)
        guard shown, let pondKey = screen.pagePond, let project = PondsModel.shared.native(key: pondKey) else { select(session.key); return }
        let room = PondRoomStore.shared.model(for: project.id)
        let cards = room.feed.jobs.compactMap(\.card)
        let sessionId = NativeAdapter.nativeId(session) ?? session.key.hostSessionId
        guard case .zoom(let cardId) = DuckClickRoute.decide(roomShown: shown, sessionId: sessionId, cards: cards),
              let card = cards.first(where: { $0.id == cardId }) else { select(session.key); return }
        // Another card is zoomed: it leaves at once and this Duck's card opens.
        if room.zoom.isActive { room.dismissZoom(app: self) }
        if room.zoomIn(card: card, app: self) == .openChat { select(session.key) }
    }
}
