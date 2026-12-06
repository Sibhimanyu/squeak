import SqueakMacCore

/// The local project whose Dashboard or Room is under the strip.
@MainActor struct PondWorkspace {
    let pond: String
    let project: NativeProject

    init?(pond: String) {
        guard let project = PondsModel.shared.native(key: pond),
              !project.id.isEmpty else { return nil }
        if let waiting = PondsModel.shared.pond(key: pond), PondStates.isGreyedRow(waiting) { return nil }
        self.pond = pond
        self.project = project
    }

    var roster: RoomRosterModel { RoomRosterStore.shared.model(for: project.id) }
    var threads: [RoomThread] { PondRoomStore.shared.model(for: project.id).feed.threads }

    /// `newDuck`: the New duck page is the centre, so no item is selected.
    func strip(store: TabStore, newDuck: Bool = false) -> PondWorkspaceStrip {
        PondWorkspaceStrip(items: store.pondItems(project.id), current: newDuck ? nil : Navigator.shared.item(of: pond))
    }
}

extension AppModel {
    /// The workspace of the Pond on screen (its page, an item over it, or the New duck page): `Screen.workspacePond`.
    var pondWorkspace: PondWorkspace? { screen.workspacePond.flatMap { PondWorkspace(pond: $0) } }

    var pondWorkspaceStrip: PondWorkspaceStrip? {
        pondWorkspace.map { $0.strip(store: tabStore) }
    }

    @discardableResult
    func openPondItem(_ item: TabItem) -> Bool { Navigator.shared.openItem(item) }

    func closePondItem(_ item: TabItem) { Navigator.shared.closeItem(item) }

    /// Opens a Duckling: the chat that holds it is a Duck, so it zooms (bare session) in its own Pond's Room (`openDuck`), the way any
    /// Duck click does. False for a chat that is not a Duck (the classic dock then shows it).
    @discardableResult
    func openDuckling(_ ref: DucklingRef) -> Bool {
        guard let parent = session(ref.session), isDuckChat(parent) else { return false }
        openDuck(parent.key, from: "duckling")
        return true
    }

    /// Opens a Duckling in its Duck's zoomed Room, else in the classic dock.
    func openDucklingAnywhere(_ ref: DucklingRef) {
        if !openDuckling(ref) { DockStore.shared.openDuckling(ref) }
    }

    func isDucklingOpen(_ ref: DucklingRef) -> Bool {
        DockStore.shared.ducklings.selected[DockStore.shared.ducklings.zone(of: ref) ?? .centre] == ref
    }

    /// Esc on a Pond's centre: an item goes back to the page, the Room to the Dashboard.
    func escapeCentre(pond: String) { Navigator.shared.send(.escape, pond: pond) }

    /// Return to the Pond page underneath and keep the item open.
    func leavePondItem(pond: String) { Navigator.shared.deselectItem(pond: pond) }

    @discardableResult
    func closeCurrentPondItem() -> Bool { Navigator.shared.closeCurrentItem() }

    /// A pin on the strip was chosen: it is already a tab, so it is selected as one (never the Stage).
    func selectPondTab(_ tab: TabItem?) {
        guard let tab else { return }
        pinPondItem(tab)
    }

    @discardableResult
    func stepPondTab(by delta: Int) -> Bool {
        guard let strip = pondWorkspaceStrip else { return false }
        selectPondTab(strip.step(by: delta))
        return true
    }

    @discardableResult
    func openPondFile(root: String, path: String) -> Bool {
        guard let workspace = pondWorkspace else { return false }
        let currentRoot = shownChatKey.flatMap { session($0)?.cwd } ?? workspace.project.rootPath
        guard root == currentRoot else { return false }
        return openStage(.pondFile(root: root, path: path), pond: workspace.pond)
    }

    @discardableResult
    func openPondDiff(session: HostSession, path: String?, stream: TabStream? = nil) -> Bool {
        guard let workspace = pondWorkspace, PondsModel.shared.key(of: session) == workspace.pond else { return false }
        // The Duck whose changes these are is the one on the bar.
        return openStage(.pondDiff(session: session.key.stringValue, path: path, stream: stream), pond: workspace.pond, duck: session.key)
    }
}
