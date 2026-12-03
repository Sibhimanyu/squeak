import SqueakMacCore
import SwiftUI

/// The one owner of each Pond's remembered page (Dashboard or Room, for the session: a Pond opens on its Dashboard and what the
/// person last picked holds until the app quits) and the one writer of it. Every change to a Pond's centre, from the switch, a
/// swipe, Esc, a deep link, the tab strip's close or the way back from a tab, is a `CentreEvent` handed to `send`; the next state
/// comes from the pure `PondCentre.step` (SqueakMacCore) and this type only carries out the difference.
@MainActor @Observable
final class PondCentreStore {
    static let shared = PondCentreStore()
    private var pages: [String: PondPage] = [:]

    /// The page `pond` rests on. Read-only for everyone but `send`.
    func page(of pond: String) -> PondPage { pages[pond] ?? .dashboard }

    /// What the pond's centre shows now, from the live state: `Screen.centre` is the one answer for the Pond on screen; another
    /// Pond has only its remembered page and item.
    func centre(pond: String) -> PondCentre {
        let model = AppModel.shared
        let screen = model.screen
        if screen.pond == pond, let centre = screen.centre { return centre }
        let item = PondWorkspace(pond: pond).flatMap { model.tabStore.currentPondItem($0.project.id) }
        return PondCentre(page: page(of: pond), item: item)
    }

    /// The one way a Pond's centre changes. `openDuck` opens the chat when the event selects a Duck.
    func send(_ event: CentreEvent, pond: String, openDuck: (String) -> Void = { _ in }) {
        let model = AppModel.shared
        let step = centre(pond: pond).step(event)
        let e = step.effects
        if let page = e.page {
            // The strip springs to the page in the same step (from where it is drawn now, so before the page is stored): the
            // pill and the pages never wait a frame on each other.
            PondPanStore.shared.state(for: pond).glide(to: page)
            pages[pond] = page
        }
        if e.deselectItem { model.leavePondItem(pond: pond) }
        if let duck = e.openDuck { openDuck(duck) }
        if step.opensPond { model.openPond(.home(project: pond), keepOrigin: step.keepsOrigin) }
    }

    /// The way back from a tab: the page the Pond's tabs were opened from.
    func goBack(to origin: PondOriginStack.Origin) { send(.goBack(to: origin.page), pond: origin.pond) }
}
