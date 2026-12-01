import Foundation

/// The single owner of each Pond's file, artifact and item tabs. Nothing else computes a strip: the view draws `tabs(pond)` as
/// it is. Duck tabs are not here: the daemon's Open Ducks of the Pond are the Duck tabs (ADR 0007), in the roster's order
/// (`RoomRoster.roster(...).open`). A Duck is never stored, never saved, and an old saved Duck entry is ignored.
///
/// The rules (owner decisions T1 to T8):
/// - A Pond with no saved list has an empty strip. Squeak never adds a tab by itself (no seeding from recency, the live
///   list or the open chat); a tab exists because the person opened it.
/// - `open` switches to a tab that is already open (never a duplicate), else inserts the new one right after the current.
/// - A Duck's tab is its Duck id, so it follows the Duck to its newest chat. Until closing sends the flag to the daemon
///   (08.3b), a closed Duck tab is only hidden for this run (`hiddenDucks`); it is never saved.
/// - A tab whose thing is gone closes itself (`prune`).
/// - One list per Pond, keyed by the Pond's id (its native project id, never a name), persisted under one key per Pond and
///   restored as it was left. An empty key means the Pond is not known yet: nothing is opened or saved under it.
public struct TabStore: Equatable, Sendable {
    public struct Strip: Codable, Equatable, Sendable {
        public var tabs: [TabItem] = []
        /// The tab the person is on (the last one opened or switched to); nil on the Dashboard or after closing the last.
        public var current: TabItem?
        /// The preview tab (at most one per Pond): a file, artifact or canvas opened by a single click. A later single
        /// click replaces it; pinning makes it a normal tab. Never a Duck.
        public var preview: TabItem?
        /// The new layout keeps its item tabs in the same Pond record, independently of the classic strip.
        fileprivate var workspaceItems: WorkspaceItems?
        /// A background item can arrive before an old classic strip has been placed in this Pond.
        fileprivate var workspaceOnly: Bool?
        public init(tabs: [TabItem] = [], current: TabItem? = nil, preview: TabItem? = nil) {
            self.tabs = tabs; self.current = current; self.preview = preview
        }
    }

    fileprivate struct WorkspaceItems: Codable, Equatable, Sendable {
        var tabs: [TabItem] = []
        var current: TabItem?
    }

    private var ponds: [String: Strip] = [:]
    /// Duck ids whose tab the person closed this run while the daemon still says Open. Memory only, never saved: it holds a
    /// Duck only while the roster lists it Open (`reconcileDucks`), so a relaunch shows every Open Duck again.
    private var hiddenDucks: Set<String> = []
    public init() {}

    // MARK: Reading

    public func tabs(_ pond: String) -> [TabItem] { ponds[pond]?.tabs ?? [] }
    public func current(_ pond: String) -> TabItem? { ponds[pond]?.current }
    public func contains(_ tab: TabItem, in pond: String) -> Bool { ponds[pond]?.tabs.contains(tab) == true }
    public func previewTab(_ pond: String) -> TabItem? { ponds[pond]?.preview }
    public func isPreview(_ tab: TabItem, in pond: String) -> Bool { ponds[pond]?.preview == tab }

    /// The Duck tabs of a Pond: the ids of its Open Ducks in the roster's order, less any closed this run. The store holds none.
    public func duckTabs(openIds: [String]) -> [String] { openIds.filter { !hiddenDucks.contains($0) } }

    /// Closes a Duck's tab for this run (nothing is saved) and returns the Duck to show next: its right neighbour among `shown`,
    /// else the left one, else nil.
    @discardableResult
    public mutating func closeDuck(_ id: String, shown: [String]) -> String? {
        hiddenDucks.insert(id)
        guard let at = shown.firstIndex(of: id) else { return nil }
        if shown.indices.contains(at + 1) { return shown[at + 1] }
        return at > 0 ? shown[at - 1] : nil
    }

    /// Forgets every hidden Duck the roster no longer lists Open (closed or deleted there): when it opens again it shows.
    public mutating func reconcileDucks(open ids: Set<String>) { hiddenDucks.formIntersection(ids) }

    /// A Duck whose close the host refused: its tab shows again.
    public mutating func showDuck(_ id: String) { hiddenDucks.remove(id) }

    /// A Duck deleted or hidden at once, before the roster's next answer.
    public mutating func hideDuck(_ id: String) { hiddenDucks.insert(id) }

    /// The saved file tabs of a Pond, in strip order.
    public func fileTabs(_ pond: String) -> [String] { tabs(pond).compactMap { $0.kind == .file ? $0.id : nil } }

    public func pondItems(_ pond: String) -> [TabItem] { ponds[pond]?.workspaceItems?.tabs ?? [] }
    public func currentPondItem(_ pond: String) -> TabItem? { ponds[pond]?.workspaceItems?.current }

    /// Ducks precede every item. A new item opened from the Dashboard, the Room or a Duck (no item is current) goes first among
    /// the items; one opened from an item tab goes right after that tab. `afterDuck` is kept for callers and changes nothing:
    /// every page without a current item behaves the same way.
    public mutating func openPondItem(_ item: TabItem, in pond: String, focus: Bool = true, afterDuck: Bool = false) {
        guard !pond.isEmpty, item.isPondItem else { return }
        var strip = ponds[pond] ?? Strip()
        if ponds[pond] == nil { strip.workspaceOnly = true }
        var items = strip.workspaceItems ?? WorkspaceItems()
        if item.kind == .duckling {
            Self.insertDuckling(item, into: &items.tabs)
        } else {
            Self.insert(item, into: &items.tabs, after: items.current, otherwiseFirst: true)
        }
        if focus { items.current = item }
        strip.workspaceItems = items
        ponds[pond] = strip
    }

    public mutating func deselectPondItem(in pond: String) {
        ponds[pond]?.workspaceItems?.current = nil
    }

    @discardableResult
    public mutating func closeCurrentPondItem(in pond: String) -> Bool {
        guard let item = currentPondItem(pond) else { return false }
        return closePondItem(item, in: pond)
    }

    /// Closing chooses the next item, then the previous one. With neither, the Pond page or Duck underneath resumes.
    @discardableResult
    public mutating func closePondItem(_ item: TabItem, in pond: String) -> Bool {
        guard var items = ponds[pond]?.workspaceItems, let index = items.tabs.firstIndex(of: item) else { return false }
        // A Duckling's tab closes back to its parent Duck (no item current), never sideways to a neighbouring item.
        if items.current == item { items.current = item.kind == .duckling ? nil : Self.neighbour(of: index, in: items.tabs) }
        items.tabs.remove(at: index)
        ponds[pond]?.workspaceItems = items
        return true
    }

    // MARK: Opening and closing

    /// Opens `item`: switches to it when it is already open, else inserts it right after the current tab (at the end when
    /// there is none). It becomes the current tab.
    public mutating func open(_ item: TabItem, in pond: String) {
        guard item.kind != .duck else { hiddenDucks.remove(item.id); return }
        guard !pond.isEmpty else { return }
        var strip = ponds[pond] ?? Strip()
        strip.workspaceOnly = nil
        Self.insert(item, into: &strip.tabs, after: strip.current)
        strip.current = item
        ponds[pond] = strip
    }

    /// Opens `item` as the Pond's preview (a single click on a file, artifact or canvas). A tab already open is only
    /// switched to. Otherwise it takes the preview's slot, or goes after the current tab. A Duck or duckling is never a
    /// preview: it opens normally (a Duck is not stored: opening one only shows it again if it was closed this run). Returns the preview it replaced, so the caller can let go of what it showed.
    @discardableResult
    public mutating func openPreview(_ item: TabItem, in pond: String) -> TabItem? {
        guard item.kind == .file || item.kind == .artifact else { open(item, in: pond); return nil }
        guard !pond.isEmpty else { return nil }
        var strip = ponds[pond] ?? Strip()
        strip.workspaceOnly = nil
        if strip.tabs.contains(item) { strip.current = item; ponds[pond] = strip; return nil }
        var replaced: TabItem?
        if let old = strip.preview, let at = strip.tabs.firstIndex(of: old) {
            strip.tabs[at] = item
            replaced = old
        } else {
            Self.insert(item, into: &strip.tabs, after: strip.current)
        }
        strip.preview = item
        strip.current = item
        ponds[pond] = strip
        return replaced
    }

    /// Pins the preview (a double-click, "Keep open", an edit): it stays a normal tab. Whether `item` was the preview.
    @discardableResult
    public mutating func pin(_ item: TabItem, in pond: String) -> Bool {
        guard var strip = ponds[pond], strip.preview == item else { return false }
        strip.preview = nil
        ponds[pond] = strip
        return true
    }

    /// Makes an open tab the current one; false when it is not open.
    @discardableResult
    public mutating func select(_ item: TabItem, in pond: String) -> Bool {
        guard var strip = ponds[pond], strip.tabs.contains(item) else { return false }
        guard strip.current != item else { return true }
        strip.current = item
        ponds[pond] = strip
        return true
    }

    /// Closes a tab and only that: the list is otherwise untouched. When it was current, its right neighbour becomes
    /// current, else the left one, else none. Returns the current tab afterwards.
    @discardableResult
    public mutating func close(_ item: TabItem, in pond: String) -> TabItem? {
        guard item.kind != .duck else { return ponds[pond]?.current }   // a Duck closes through `closeDuck`
        guard var strip = ponds[pond], let at = strip.tabs.firstIndex(of: item) else { return ponds[pond]?.current }
        if strip.current == item { strip.current = Self.neighbour(of: at, in: strip.tabs) }
        strip.tabs.remove(at: at)
        if strip.preview == item { strip.preview = nil }
        ponds[pond] = strip
        return strip.current
    }

    /// Moves `source` to the landing (before or after its anchor), decided by `TabDrop`. False when either tab is not in
    /// the list or nothing would change.
    @discardableResult
    public mutating func move(_ source: TabItem, to landing: TabDrop.Landing<TabItem>, in pond: String) -> Bool {
        guard var strip = ponds[pond], source != landing.anchor,
              strip.tabs.contains(source), strip.tabs.contains(landing.anchor) else { return false }
        let moved = TabDrop.applying(landing, moving: source, in: strip.tabs)
        guard moved != strip.tabs else { return false }
        strip.tabs = moved
        ponds[pond] = strip
        return true
    }

    // MARK: Things that go away

    /// Closes every tab whose thing no longer exists (`exists` says which do): a deleted Duck, a removed file, a gone
    /// canvas. Returns the Ponds that changed.
    @discardableResult
    public mutating func prune(exists: (TabItem) -> Bool) -> [String] {
        var changed: [String] = []
        for pond in Array(ponds.keys) {
            let gone = tabs(pond).filter { !exists($0) }
            for tab in gone { close(tab, in: pond) }
            if !gone.isEmpty { changed.append(pond) }
        }
        return changed
    }

    private static func insert(_ item: TabItem, into tabs: inout [TabItem], after current: TabItem?, otherwiseFirst: Bool = false) {
        guard !tabs.contains(item) else { return }
        let index = current.flatMap { tabs.firstIndex(of: $0) }.map { $0 + 1 } ?? (otherwiseFirst ? 0 : tabs.count)
        tabs.insert(item, at: index)
    }

    /// A Duckling's pill goes after the ones its parent already has, else first among the items (the strip draws it right
    /// after the parent Duck's tab, see `PondWorkspaceStrip.tabs`).
    private static func insertDuckling(_ item: TabItem, into tabs: inout [TabItem]) {
        guard !tabs.contains(item) else { return }
        let siblings = tabs.indices.filter { tabs[$0].kind == .duckling && tabs[$0].parentDuck == item.parentDuck }
        tabs.insert(item, at: (siblings.last ?? -1) + 1)
    }

    private static func neighbour(of index: Int, in tabs: [TabItem]) -> TabItem? {
        if tabs.indices.contains(index + 1) { return tabs[index + 1] }
        return index > 0 ? tabs[index - 1] : nil
    }
}

// MARK: Persistence: one key per Pond

public extension TabStore {
    static let keyPrefix = "tabs.pond."

    static func defaultsKey(_ pond: String) -> String { keyPrefix + pond }

    /// The lists saved in `defaults`, one per Pond. A saved Duck tab is dropped: Duck tabs come from the daemon. The older
    /// per-name keys (`streamTabs`, `tabs.legacy.*`) are no longer read.
    init(restoring defaults: UserDefaults) {
        self.init()
        for key in defaults.dictionaryRepresentation().keys where key.hasPrefix(Self.keyPrefix) {
            guard let data = defaults.data(forKey: key), var strip = try? JSONDecoder().decode(Strip.self, from: data) else { continue }
            strip.dropDucks()
            ponds[String(key.dropFirst(Self.keyPrefix.count))] = strip
        }
    }

    /// Writes one Pond's list (its key only).
    func save(pond: String, to defaults: UserDefaults) {
        guard let strip = ponds[pond], let data = try? JSONEncoder().encode(strip) else { return }
        defaults.set(data, forKey: Self.defaultsKey(pond))
    }
}

private extension TabStore.Strip {
    mutating func dropDucks() {
        tabs.removeAll { $0.kind == .duck }
        if current?.kind == .duck { current = nil }
        if preview?.kind == .duck { preview = nil }
    }
}
