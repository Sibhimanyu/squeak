/// The centre strip in the new layout: the Pond's opened items (files, diffs, artifacts, Notebook, rail tools) as oval tabs over its
/// Dashboard or Room. The tab store owns them. A Duck is never in it: a Duck is shown zoomed in the Room.
public struct PondWorkspaceStrip: Equatable, Sendable {
    public let items: [TabItem]
    public let currentItem: TabItem?

    public init(items: [TabItem], current: TabItem?) {
        self.items = items
        currentItem = current
    }

    public var isEmpty: Bool { items.isEmpty }

    /// Every tab of the one bar, in order.
    public func tabs() -> [PondStripTab] { items.map { PondStripTab(item: $0) } }

    /// The item ⌃Tab (`delta` 1) or ⌃⇧Tab (-1) lands on: the next or previous item, wrapping. With no item showing (the Room or
    /// the Dashboard), the first or last one.
    public func step(by delta: Int) -> TabItem? {
        guard !items.isEmpty else { return nil }
        guard let currentItem, let index = items.firstIndex(of: currentItem) else {
            return delta < 0 ? items.last : items.first
        }
        let offset = (index + delta % items.count + items.count) % items.count
        return items[offset]
    }
}

/// Which edges of the horizontal strip still have content past the viewport.
public struct PondStripOverflow: Equatable, Sendable {
    public let leading: Bool
    public let trailing: Bool

    public init(contentStart: Double, contentEnd: Double, viewport: Double) {
        leading = contentStart < -1
        trailing = contentEnd > viewport + 1
    }

    public var isOverflowing: Bool { leading || trailing }
}

/// One oval tab of the bar: an item, closable.
public struct PondStripTab: Equatable, Sendable, Identifiable {
    public var item: TabItem
    public var id: TabItem { item }
    public init(item: TabItem) { self.item = item }
}
