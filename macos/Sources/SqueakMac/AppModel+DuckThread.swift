import Foundation
import SqueakMacCore

extension AppModel {
    /// A click on a Duck inside the Room (or Reply on its message), or from outside it (the Tasks popout and page): the Duck's thread
    /// opens on the Room's right. From outside the Room the Pond's Room comes forward first: an open Stage is closed, the page goes to
    /// the Room, then the thread target is set. `quoteText` is the quoted message's words, shown until the thread itself lists it.
    func openDuckThread(sessionId: String, pond: String, quotePostId: String? = nil, quoteText: String? = nil) {
        guard let project = PondsModel.shared.native(key: pond) else { return }
        let stage = stages.model(for: pond)
        for step in DuckThreadEntry.steps(roomShownForPond: screen.shows == .pondPage(.room) && screen.pagePond == pond, stageOpen: stage.state.isOpen) {
            switch step {
            case .closeStage: stage.dismiss(app: self)
            case .showRoom: showRoom(of: pond)
            case .setThread: break
            }
        }
        PondRoomStore.shared.model(for: project.id).openDuckThread(
            RoomThreadTarget(pondKey: pond, sessionId: sessionId, quotePostId: quotePostId), quoteText: quoteText)
    }
}
