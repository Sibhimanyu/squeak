import Foundation
import SqueakMacCore

/// What a rail belongs to: one Duck's chat, or the Pond itself (the Room and the Dashboard).
@MainActor enum WorkPaneScope {
    case duck(HostSession)
    case pond(PondWorkScope)

    var key: String {
        switch self {
        case .duck(let s): WorkPaneActions.duckKey(s)
        case .pond(let p): p.paneKey
        }
    }

    var title: String {
        switch self {
        case .duck(let s): AppModel.shared.workbenchTitle(s)
        case .pond(let p): p.name
        }
    }
}

/// The new layout's gate and the ways into the rail's popouts. A popout opens only through these, and only from something a
/// person (or a Duck they asked) opened, never from data changing.
@MainActor enum WorkPaneActions {
    /// A chat shows as a Duck view (rail, work pane, no tabs or dock).
    static func isDuckView(_ session: HostSession?) -> Bool {
        guard let session, let pond = PondsModel.shared.key(of: session) else { return false }
        return DuckAvatarRowView.isAvailable(pond: pond, in: PondsModel.shared)
    }

    static func duckKey(_ session: HostSession) -> String {
        WorkPaneMetrics.duckKey(duckId: session.duckId, sessionKey: session.key.stringValue)
    }

    /// The Pond whose page is on screen, when the new layout gives it a Pond-scoped pane (a Pond with a folder on this Mac).
    static func pondScope(model: AppModel) -> PondWorkScope? {
        guard let key = pondPageKey(model: model), let project = PondsModel.shared.native(key: key) else { return nil }
        if let waiting = PondsModel.shared.pond(key: key), PondStates.isGreyedRow(waiting) { return nil }
        guard WorkPaneScopeRule.pondScope(onPondPage: true, hasLocalFolder: !project.rootPath.isEmpty) else { return nil }
        return PondWorkScope(key: key, projectId: project.id, name: PondsModel.shared.name(key: key), root: project.rootPath)
    }

    /// Room v3: the Duck whose chat a zoomed card shows, while the Room is the page. The rail follows it exactly as it does on the
    /// Duck's chat tab (`RailContext.for`); nothing else about the rail changes, and Esc brings the Pond's rail back.
    static func zoomedDuck(model: AppModel) -> HostSession? {
        guard model.screen.shows == .pondPage(.room), let key = pondPageKey(model: model), let project = PondsModel.shared.native(key: key) else { return nil }
        let zoom = PondRoomStore.shared.model(for: project.id).zoom
        guard case .duck(let sessionKey) = RailContext.for(roomZoom: zoom, duckView: nil, onPondPage: true) else { return nil }
        return model.session(sessionKey)
    }

    /// The Pond whose own page is on screen: its Dashboard or Room, or the New duck page opened from it.
    static func pondPageKey(model: AppModel) -> String? { model.screen.pagePond }

    /// A shortcut or menu item for a list tool (Changes, Files): opens its popover on the rail, or closes it when it is the
    /// one open. False when the page has no rail (the caller keeps the old behaviour).
    @discardableResult
    static func toggleRail(_ tool: RailTool, model: AppModel) -> Bool {
        guard pageKey(model: model) != nil else { return false }
        RailPopoverState.shared.toggle(tool)
        return true
    }

    /// A person's action that shows a list (a folder revealed, a review asked for): opens the popover, never closes it.
    @discardableResult
    static func showRail(_ tool: RailTool, model: AppModel) -> Bool {
        guard pageKey(model: model) != nil else { return false }
        RailPopoverState.shared.set(tool, open: true)
        return true
    }

    /// The scope an expanded tool's tab draws its list for: the Duck on screen, else the Pond page, else the open Pond itself.
    static func scope(model: AppModel) -> WorkPaneScope? {
        if let zoomed = zoomedDuck(model: model) { return .duck(zoomed) }
        if model.focus.page == .chat, let session = model.selectedSession, isDuckView(session) { return .duck(session) }
        if let pond = pondScope(model: model) { return .pond(pond) }
        guard let workspace = model.pondWorkspace else { return nil }
        return .pond(PondWorkScope(
            key: workspace.pond, projectId: workspace.project.id, name: PondsModel.shared.name(key: workspace.pond), root: workspace.project.rootPath))
    }

    /// The key of the new-layout page on screen (a Pond page or a Duck view); nil in the classic layout and elsewhere.
    private static func pageKey(model: AppModel) -> String? {
        if let zoomed = zoomedDuck(model: model) { return duckKey(zoomed) }
        if let pond = pondScope(model: model) { return pond.paneKey }
        guard model.focus.page == .chat, let session = model.selectedSession, isDuckView(session) else { return nil }
        return duckKey(session)
    }

    /// The page on screen as the Terminal toggle sees it (what the folder is made of).
    static func terminalPage(model: AppModel) -> TerminalToggle.Page {
        if let zoomed = zoomedDuck(model: model) {
            let pondFolder = PondsModel.shared.key(of: zoomed).flatMap { PondsModel.pondTerminalFolder($0) }
            return .duck(paneKey: duckKey(zoomed), cwd: zoomed.cwd, pondFolder: pondFolder)
        }
        if let pond = pondScope(model: model) { return .pond(paneKey: pond.paneKey, folder: pond.root) }
        guard pageKey(model: model) != nil, let session = model.selectedSession else { return .none }
        let pondFolder = PondsModel.shared.key(of: session).flatMap { PondsModel.pondTerminalFolder($0) }
        return .duck(paneKey: duckKey(session), cwd: session.cwd, pondFolder: pondFolder)
    }

    /// The one Terminal toggle: ⌘J (Window menu), the rail's Terminal icon, the palette and the notification all end here.
    /// Opens or closes the Terminal popout for the page on screen, in the right folder, with the keys in the shell (the shell
    /// itself belongs to `TerminalHost`, so closing the popout never ends it). False when the page has no rail (the caller
    /// keeps the classic dock).
    @discardableResult
    static func toggleTerminal(model: AppModel) -> Bool {
        let popouts = RailPopoverState.shared
        switch TerminalToggle.decide(page: terminalPage(model: model), shownFor: popouts.isOpen(.terminal) ? pageKey(model: model) : nil) {
        case .classic: return false
        case .close: popouts.close()
        case .open:
            // Before the popout mounts, so the shell takes the keys the moment it is drawn (also a shell that already exists).
            TerminalHost.shared.focusPending = true
            popouts.set(.terminal, open: true)
        }
        return true
    }
}
