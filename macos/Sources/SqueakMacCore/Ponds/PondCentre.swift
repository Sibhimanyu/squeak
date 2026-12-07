import Foundation

/// What a pond's centre shows: one value that the Dashboard | Room switch, the tabs, the swipe and Esc all read
/// and write, so none of them can disagree with the page drawn below (the 2.34.6 bug: the switch said Room while the page was
/// the Dashboard, because the strip's own copy of the page went stale while the pond page was not mounted).
/// Pure: the views build it from live state, apply one event and carry out the difference.
public struct PondCentre: Equatable, Sendable {
    public enum Shows: Equatable, Sendable {
        case page(PondPage)
        case item(TabItem)
        /// The New duck page: its own state, with no Duck selected and no page selected.
        case newDuck
    }

    /// What Esc does next.
    public enum EscapeStep: Equatable, Sendable { case deselectItem, toDashboard, closeNewDuck, nothing }

    /// The pond page underneath everything: the one the switch last picked, remembered while an item covers it.
    public private(set) var page: PondPage
    /// The selected item tab (a file, diff, Notebook...), over the page.
    public private(set) var item: TabItem?
    /// The New duck page is open. It covers everything, and no item is selected.
    public private(set) var newDuck: Bool

    public init(page: PondPage = .dashboard, item: TabItem? = nil, newDuck: Bool = false) {
        self.page = page; self.newDuck = newDuck
        // A page that is its own state leaves no item selected: the last one never leaks into it.
        self.item = newDuck ? nil : item
    }

    public var shows: Shows {
        if newDuck { return .newDuck }
        if let item { return .item(item) }
        return .page(page)
    }

    /// The switch's selected segment: a page only when a page is what shows.
    public var switchSelection: PondPage? {
        if case .page(let p) = shows { return p }
        return nil
    }

    /// The page the Dashboard/Room strip must rest on whenever it is mounted: always the remembered page, never a copy.
    public var stripPage: PondPage { page }

    /// The tab row's selected tab.
    public var selectedTab: TabItem? {
        switch shows {
        case .item(let i): i
        case .page, .newDuck: nil
        }
    }

    /// The New duck page: over the page, with no item selected.
    public mutating func startNewDuck() { newDuck = true; item = nil }

    /// Anything that covers the page (the Stage) leaves the New duck page, which would otherwise hide it.
    public mutating func leaveNewDuck() { newDuck = false }

    /// The switch: that page, leaving any item or the New duck page.
    public mutating func switchTo(_ target: PondPage) { page = target; item = nil; newDuck = false }

    /// An item tab: over the page underneath.
    public mutating func selectItem(_ tab: TabItem) { item = tab; newDuck = false }

    /// A two-finger swipe moves the page strip, which only shows while a page does.
    public mutating func swipe(to target: PondPage) {
        guard case .page = shows else { return }
        page = target
    }

    /// What to carry out to get from `old` (what was on screen) to this value (after an event): the one list the views apply,
    /// so the switch, the swipe and Esc all change the screen the same way.
    public struct Effects: Equatable, Sendable {
        public var page: PondPage?
        public var deselectItem = false
        public var openNewDuck = false
        public var closeNewDuck = false
        public var isEmpty: Bool { page == nil && !deselectItem && !openNewDuck && !closeNewDuck }
    }

    public func effects(from old: PondCentre) -> Effects {
        var e = Effects()
        if page != old.page { e.page = page }
        if old.item != nil, item == nil { e.deselectItem = true }
        if newDuck, !old.newDuck { e.openNewDuck = true }
        if !newDuck, old.newDuck { e.closeNewDuck = true }
        return e
    }

    public var escapeStep: EscapeStep {
        switch shows {
        case .item: .deselectItem
        case .newDuck: .closeNewDuck
        case .page(.room): .toDashboard
        case .page(.dashboard): .nothing
        }
    }

    public mutating func escape() {
        switch escapeStep {
        case .deselectItem: item = nil
        case .toDashboard: switchTo(.dashboard)
        case .closeNewDuck: newDuck = false
        case .nothing: break
        }
    }
}
