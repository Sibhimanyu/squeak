import Foundation

/// The one place a Pond's tab strip is composed (ADR 0007). Two owners feed it and it decides nothing about either:
/// - the daemon owns every Duck's Open or Closed flag and the order it was opened in (`/state`, decoded into the roster). The
///   Duck tabs are the roster's open Ducks in that order. The Mac never re-derives open or closed and never reorders them.
/// - `TabStore` owns the Mac's local items (files, canvases, diffs, Ducklings) and their order. They stay local.
/// Closing a Duck's tab is a request to the daemon (`DuckTabPolicy.setOpen`); the strip changes when `/state` says so.
/// `Overlay` is the one optimistic piece: it hides a Duck whose close was just asked, only until `/state` agrees or the request
/// fails. It never adds, reorders or opens anything, and it yields to the daemon on every read.
public enum WorkbenchTabs {
    /// Duck ids whose close was just requested while the daemon still says Open. Memory only, never saved.
    public struct Overlay: Equatable, Sendable {
        private var closing: Set<String> = []
        public init() {}

        public func hides(_ id: String) -> Bool { closing.contains(id) }
        public mutating func closeRequested(_ id: String) { closing.insert(id) }
        /// The request failed, or the Duck was opened again: its tab shows.
        public mutating func cancel(_ id: String) { closing.remove(id) }
        /// `/state` answered: a Duck it no longer lists Open has been closed there, so the hint is spent. A Duck it still lists
        /// Open stays hidden until it says otherwise or the request fails.
        public mutating func reconcile(open ids: Set<String>) { closing.formIntersection(ids) }
    }

    // MARK: Ducks, as the daemon has them

    /// The daemon's open Ducks in the strip's order: the time each was opened (`openedAt`, else created), so a re-opened Duck
    /// lands on the right and activity never moves a tab. Ducks with no time keep the daemon's list order after those with one.
    public static func ordered(open: [RosterDuck]) -> [RosterDuck] {
        open.enumerated().sorted { a, b in
            switch (a.element.openedAt, b.element.openedAt) {
            case let (x?, y?) where x != y: return x < y
            case (_?, nil): return true
            case (nil, _?): return false
            default: return a.offset < b.offset
            }
        }.map(\.element)
    }

    /// The Duck tabs' ids: the daemon's open Ducks in strip order, less any the overlay hides.
    public static func duckIds(open: [RosterDuck], overlay: Overlay = Overlay()) -> [String] {
        ordered(open: open).map(\.id).filter { !overlay.hides($0) }
    }

    /// The tab to show after `tab` goes: its right neighbour in `tabs`, else the left one, else nil.
    public static func neighbour<T: Equatable>(of tab: T, in tabs: [T]) -> T? {
        guard let at = tabs.firstIndex(of: tab) else { return nil }
        return neighbour(at: at, in: tabs)
    }

    public static func neighbour<T>(at index: Int, in tabs: [T]) -> T? {
        if tabs.indices.contains(index + 1) { return tabs[index + 1] }
        return index > 0 ? tabs[index - 1] : nil
    }

    // MARK: The strip

    /// The strip's tabs: every Duck of `ducks` (already the daemon's, in `ordered` order) with the items after them. A Duckling's
    /// pill follows its parent Duck's tab (`ducklings` has the host's record of each); one whose parent is not drawn follows the
    /// Ducks, before the other items.
    public static func tabs(
        ducks: [DuckRowAvatar], selectedDuck: String?, items: [TabItem], activity: String? = nil,
        ducklings: [TabItem: Duckling] = [:], status: (DuckRowAvatar) -> ChatStatus? = { _ in nil }, now: Date = Date()
    ) -> [PondStripTab] {
        func pill(_ item: TabItem) -> PondStripTab {
            guard item.kind == .duckling else { return PondStripTab(item: item, duck: nil, closable: true, title: nil, status: nil) }
            let parent = item.parentDuck.flatMap { id in ducks.first { $0.id == id } }
            return PondStripTab(
                item: item, duck: nil, closable: true, title: PondDucklingTab.title(ducklings[item]),
                status: PondDucklingTab.status(parent: parent?.name, duckling: ducklings[item], now: now))
        }
        var out: [PondStripTab] = []
        for duck in ducks {
            out.append(PondStripTab(
                item: .duck(duck.id), duck: duck, closable: !duck.isOpen || PondTabStatus.canClose(status: status(duck)),
                title: PondTabStatus.title(for: duck),
                status: PondTabStatus.fullLine(for: duck, status: status(duck), activity: duck.id == selectedDuck ? activity : nil)))
            out += items.filter { $0.kind == .duckling && $0.parentDuck == duck.id }.map(pill)
        }
        let placed = Set(out.map(\.item))
        let rest = items.filter { !placed.contains($0) }
        return out + (rest.filter { $0.kind == .duckling } + rest.filter { $0.kind != .duckling }).map(pill)
    }

    /// The tab on screen once `tabs` is what the strip holds: `current` while its tab is there; when its tab vanished (it was in
    /// `before`), its neighbour there; else nil (the Pond page or Duck underneath).
    public static func settle(current: TabItem?, before: [TabItem], after: [TabItem]) -> TabItem? {
        guard let current else { return nil }
        if after.contains(current) { return current }
        guard let at = before.firstIndex(of: current) else { return nil }
        // The nearest tab after it that survived, else the nearest before it.
        if let next = before[(at + 1)...].first(where: after.contains) { return next }
        return before[..<at].last(where: after.contains)
    }

    /// The local tabs whose thing no longer exists (`exists` says which do): they close themselves. A Duck is never pruned here:
    /// the daemon's list is the Duck tabs.
    public static func prune(_ tabs: [TabItem], exists: (TabItem) -> Bool) -> [TabItem] {
        tabs.filter { $0.kind != .duck && !exists($0) }
    }
}
