import SqueakMacCore
import SwiftUI

/// The one owner of pond navigation on the Mac: each pond's remembered page (Dashboard or Room, from the pure
/// `PondNavigation` in SqueakMacCore) and where tabs opened from a pond came from (`PondOriginStack`, the way back). The
/// Duck and the item a centre shows live with their owners (`AppModel.location`, the tab store); `centre(pond:)` is the one
/// place they are joined with the page, and `Screen` is resolved from the same page.
///
/// Every change to a pond's centre (the switch, a swipe, Esc, a deep link, the tab strip's close, the way back from a tab) is
/// a `CentreEvent` handed to `send`; the next state comes from the pure `PondCentre.step` and this type carries out the
/// difference. Everything that draws a page (the header's pill, the strip at rest, the room's `shown`, accessibility, the bar)
/// reads `page(of:)`; the pan strip only animates toward it and keeps no page of its own.
@MainActor @Observable
final class Navigator {
    static let shared = Navigator()
    private var navigation = PondNavigation()
    /// Where tabs opened from a pond came from. Not drawn by any view, so it is not observed.
    @ObservationIgnored private var origins = PondOriginStack()

    /// The page `pond` rests on. Read-only for everyone but `send`.
    func page(of pond: String) -> PondPage { navigation.page(of: pond) }

    /// What the pond's centre shows now, from the live state: `Screen.centre` is the one answer for the Pond on screen; another
    /// Pond has only its remembered page and item.
    func centre(pond: String) -> PondCentre {
        let model = AppModel.shared
        let screen = model.screen
        if screen.pond == pond, let centre = screen.centre { return centre }
        let item = PondWorkspace(pond: pond).flatMap { model.tabStore.currentPondItem($0.project.id) }
        return navigation.centre(pond: pond, item: item)
    }

    /// The one way a Pond's centre changes. `openDuck` opens the chat when the event selects a Duck.
    func send(_ event: CentreEvent, pond: String, openDuck: (String) -> Void = { _ in }) {
        let model = AppModel.shared
        let step = navigation.send(event, pond: pond, live: centre(pond: pond))
        let e = step.effects
        // The strip springs to the page in the same step (from where it is drawn now); the page it springs to is the one just
        // stored, so the pill and the pages never wait a frame on each other.
        if let page = e.page { PondPanStore.state(for: pond).glide(to: page) }
        if e.deselectItem { model.leavePondItem(pond: pond) }
        if let duck = e.openDuck { openDuck(duck) }
        if step.opensPond { model.openPond(.home(project: pond), keepOrigin: step.keepsOrigin) }
    }

    // MARK: The way back

    /// A tab was opened from `page` of `pond`.
    func opened(tab: String, pond: String, page: PondPage) { origins.opened(tab: tab, pond: pond, page: page) }
    /// A tab closed: non-nil when it was the last one opened from its pond.
    func closed(tab: String) -> PondOriginStack.Origin? { origins.closed(tab: tab) }
    /// A pond opened on its own: nothing is waiting to come back to.
    func clearOrigin() { origins.clear() }

    /// The way back from a tab: the page the Pond's tabs were opened from.
    func goBack(to origin: PondOriginStack.Origin) { send(.goBack(to: origin.page), pond: origin.pond) }

    static func ducklingTab(_ ref: DucklingRef) -> String { "duckling:\(ref.session.stringValue):\(ref.taskId)" }
}
