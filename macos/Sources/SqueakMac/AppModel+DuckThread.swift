import Foundation
import SqueakMacCore

// Lane R stand-ins for lane Z's `AppModel.openDuckThread` / `openDuckTab`; the manager keeps Z's at merge.

extension AppModel {
    /// A click on a Duck inside the Room (or Reply on its message): the Duck's thread opens on the Room's right. `quoteText` is the
    /// quoted message's words, shown until the thread itself lists that message.
    func openDuckThread(sessionId: String, pond: String, quotePostId: String? = nil, quoteText: String? = nil) {
        guard let project = PondsModel.shared.native(key: pond) else { return }
        PondRoomStore.shared.model(for: project.id).openDuckThread(
            RoomThreadTarget(pondKey: pond, sessionId: sessionId, quotePostId: quotePostId), quoteText: quoteText)
    }

    /// "Open Duck" and ⌘-click: the Duck's chat as a tab.
    /// TODO(manager): replace with Z's `openDuckTab(sessionId:pond:)`; this is the existing pin path (`pinDuck`).
    @discardableResult
    func openDuckTab(sessionId: String, pond: String) -> Bool {
        guard let key = pondDuckSession(sessionId)?.key else { return false }
        return pinDuck(key)
    }
}
