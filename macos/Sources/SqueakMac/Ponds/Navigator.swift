import SqueakMacCore
import SwiftUI

/// The one owner of pond navigation on the Mac: each pond's remembered page (Dashboard or Room, from the pure
/// `PondNavigation` in SqueakMacCore). The item a centre shows lives with its owner (the tab store); `centre(pond:)` is the one
/// place it is joined with the page, and `Screen` is resolved from the same page.
///
/// Every change to a pond's centre (the switch, a swipe, Esc, the New duck page) is a `CentreEvent` handed to `send`; the next state comes from the pure `PondCentre.step` and this type carries out the
/// difference. Everything that draws a page (the header's pill, the strip at rest, the room's `shown`, accessibility, the bar)
/// reads `page(of:)`; the pan strip only animates toward it and keeps no page of its own.
@MainActor @Observable
final class Navigator {
    static let shared = Navigator()
    private var navigation = PondNavigation()
    /// The page `pond` rests on. Read-only for everyone but `send`.
    func page(of pond: String) -> PondPage { navigation.page(of: pond) }

    /// What the pond's centre shows now, from the live state: `Screen.centre` is the one answer for the Pond on screen; another
    /// Pond has only its remembered page and item.
    func centre(pond: String) -> PondCentre {
        let model = AppModel.shared
        let screen = model.screen
        if screen.pond == pond, let centre = screen.centre { return centre }
        return navigation.centre(pond: pond, item: item(of: pond))
    }

    /// The one way a Pond's centre changes.
    func send(_ event: CentreEvent, pond: String) {
        let model = AppModel.shared
        let step = navigation.send(event, pond: pond, live: centre(pond: pond))
        let e = step.effects
        // The strip springs to the page in the same step (from where it is drawn now); the page it springs to is the one just
        // stored, so the pill and the pages never wait a frame on each other.
        if let page = e.page { PondPanStore.state(for: pond).glide(to: page) }
        if e.deselectItem { deselectItem(pond: pond) }
        if step.opensPond { model.openPond(.home(project: pond)) }
    }

    // MARK: The pond's open item

    /// The item tab the pond's centre shows over its page. The only reader of the store's current item: every other
    /// surface reads `centre(pond:)`, `Screen.centre` or this. (The tab store keeps the tab list, its order and what is saved;
    /// which tab is current is read and written only here.)
    func item(of pond: String) -> TabItem? {
        guard let workspace = PondWorkspace(pond: pond) else { return nil }
        return AppModel.shared.tabStore.currentPondItem(workspace.project.id)
    }

    /// A click on an item, routed by `PinRoute` (ADR 0014): a plain click on a canvas, artifact, diff or file opens the Stage, a Duck
    /// zooms in its Room, a tool or Memory item (no full view yet) is a pin; ⌘-click pins anything. False with no Pond workspace.
    @discardableResult
    func openItem(_ item: TabItem, command: Bool = PinModifiers.commandHeld) -> Bool {
        let model = AppModel.shared
        guard let workspace = model.pondWorkspace else { return false }
        switch PinRoute.forClick(command: command, item: item) {
        case .stage: return model.openStage(.navigatorItem(item), pond: workspace.pond)
        case .duckTab:
            guard let key = item.duckSession.flatMap({ SessionKey(stringValue: $0) }) else { return false }
            model.openDuck(key, from: "pin")
            return true
        case .pin: return pinItem(item)
        }
    }

    /// "Open as tab": `item` becomes the Pond on screen's current pin (switching to it when pinned already). False with no Pond workspace.
    @discardableResult
    func pinItem(_ item: TabItem) -> Bool {
        guard let workspace = AppModel.shared.pondWorkspace else { return false }
        return pinItem(item, pond: workspace.pond)
    }

    /// Pins `item` in `pond` (the Pond a Duck belongs to need not be the one on screen: the caller shows it).
    @discardableResult
    func pinItem(_ item: TabItem, pond: String) -> Bool {
        let model = AppModel.shared
        guard let workspace = PondWorkspace(pond: pond) else { return false }
        // Selecting a tab from the New duck page leaves it (the page would hide the tab); the core event decides, openPond runs first
        // because it deselects the item, which this pin then selects.
        send(.selectItem(item), pond: pond)
        // The Stage covers a pin: a pin made from it takes its place.
        model.stages.model(for: pond).dismiss(app: model)
        model.updatePondItems(in: workspace.project.id) { $0.openPondItem(item, in: workspace.project.id) }
        RailRecentStore.shared.note(item, in: workspace.project.id)
        RailPopoverState.shared.close()
        return true
    }

    func isPinned(_ item: TabItem) -> Bool {
        guard let workspace = AppModel.shared.pondWorkspace else { return false }
        return AppModel.shared.tabStore.pondItems(workspace.project.id).contains(item)
    }

    /// Adds `item` to the pond's tabs without selecting it (a file a Duck showed).
    func addItemInBackground(_ item: TabItem, pond: String) {
        AppModel.shared.updatePondItems(in: pond) { $0.openPondItem(item, in: pond, focus: false) }
    }

    /// Closes `item` on the Pond on screen; when it was the current one, the neighbour takes over, else the page underneath shows.
    func closeItem(_ item: TabItem) {
        let model = AppModel.shared
        guard let workspace = model.pondWorkspace else { return }
        if let tool = item.railTool { RailPopoverState.shared.tabClosed(tool) }
        model.updatePondItems(in: workspace.project.id) { $0.closePondItem(item, in: workspace.project.id) }
    }

    /// Closes the current item (⌘W). True when there is a workspace to take the key, even with nothing to close.
    @discardableResult
    func closeCurrentItem() -> Bool {
        guard let workspace = AppModel.shared.pondWorkspace else { return false }
        guard let item = item(of: workspace.pond) else { return true }
        closeItem(item)
        return true
    }

    /// Back to the page underneath; the item stays open.
    func deselectItem(pond: String) {
        guard let workspace = PondWorkspace(pond: pond), item(of: pond) != nil else { return }
        AppModel.shared.updatePondItems(in: workspace.project.id) { $0.deselectPondItem(in: workspace.project.id) }
    }
}
