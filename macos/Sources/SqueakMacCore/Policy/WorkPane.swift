import Foundation

// DESIGN.md 8.12: every rail tool (Changes, Files, Artifacts, Tasks, Notebook, Terminal) opens as the one popout from the
// rail (`RailTool`, `ToolPopoutState`) with Expand to a tab. There is no side pane any more. Everything the window needs to
// decide about a popout lives here, pure. The views only draw.

public enum WorkPaneMetrics {
    public static let railWidth: Double = 52
    /// A rail count: nothing for zero, "99+" past 99.
    public static func badge(count: Int?) -> String? {
        guard let count, count > 0 else { return nil }
        return count > 99 ? "99+" : String(count)
    }

    /// One key per Pond (its project id), for the Pond-scoped pane in the Room.
    public static func pondKey(projectId: String) -> String { "pond:\(projectId)" }

    /// One key per Duck: its id (the Duck follows its chats), else the chat's own key.
    public static func duckKey(duckId: String?, sessionKey: String) -> String {
        if let duckId, !duckId.isEmpty { return "duck:\(duckId)" }
        return "chat:\(sessionKey)"
    }
}

/// Spec 09 / ADR 0008: the one popout every rail tool opens as, and the Expand that turns it into a Pond tab. Pure: the
/// views draw it and never decide. A tool provides content (`ToolHost`), never its container; this state is the only place
/// that says where the content lives.
public struct ToolPopoutState: Equatable, Sendable {
    /// The tool whose popout is open (one at a time).
    public private(set) var open: RailTool?
    /// The item previewed inside the open popout; nil while only the list shows.
    public private(set) var pick: TabItem?
    /// The item each expanded tool's tab shows beside its list.
    public private(set) var tabPicks: [RailTool: TabItem] = [:]

    public init() {}

    /// What Expand produced: the tab to open and the item it shows.
    public struct Expansion: Equatable, Sendable {
        public let tab: TabItem
        public let selection: TabItem?
    }

    public func isOpen(_ tool: RailTool) -> Bool { open == tool }

    /// The popout shows list + preview (it grows) once an item is picked and the tool previews.
    public var isGrown: Bool { open?.hasPreview == true && pick != nil }

    /// The rail icon: opens the tool's popout, or closes it when it is the one open. Always fresh (no remembered preview).
    public mutating func toggle(_ tool: RailTool) {
        if open == tool { close() } else { open = tool; pick = nil }
    }

    /// The popout's own open binding (outside click, Esc) or a person's action that shows a list.
    public mutating func set(_ tool: RailTool, open on: Bool) {
        if on { if open != tool { open = tool; pick = nil } } else if open == tool { close() }
    }

    /// A click outside the popout closes it. A tab is never collapsed by it.
    public mutating func outsideClick() { close() }

    public mutating func close() { open = nil; pick = nil }

    /// Picks an item in the open popout: it previews inside the popout, which stays open and grows. Tools without a
    /// preview ignore it (the caller acts on the row itself).
    public mutating func pick(_ item: TabItem) {
        guard let open, open.hasPreview else { return }
        pick = item
    }

    /// Expand: the open popout's tool, with its selected item, becomes a Pond tab; the popout closes. Nil when no popout
    /// (or a tool without a tab) is open.
    @discardableResult
    public mutating func expand() -> Expansion? {
        guard let open, open.canExpand else { return nil }
        let selection = pick
        if let selection { tabPicks[open] = selection } else { tabPicks[open] = nil }
        close()
        return Expansion(tab: .tool(open), selection: selection)
    }

    /// Picking an item inside an expanded tool's tab (same ToolHost, other container).
    public mutating func pickInTab(_ tool: RailTool, _ item: TabItem) { tabPicks[tool] = item }

    public func tabPick(_ tool: RailTool) -> TabItem? { tabPicks[tool] }

    /// The tab was closed: its selection goes with it, and the tool opens as a popout next time (no collapse).
    public mutating func tabClosed(_ tool: RailTool) { tabPicks[tool] = nil }
}

public enum ToolPopoutMetrics {
    /// The mock's numbers (docs/mocks/2026-11-30/popouts-and-memory): 340 for the list, 740 once a preview sits beside it.
    public static let listWidth: Double = 340
    public static let previewWidth: Double = 400
    public static let height: Double = 460
    /// The Terminal popout is one pane (no preview split): wider and shorter than a list (mock 2026-11-30, frame 3a).
    public static let terminalWidth: Double = 600
    public static let terminalHeight: Double = 360
    /// The popout's width: the list alone, or list + preview once an item is picked.
    public static func width(grown: Bool) -> Double { grown ? listWidth + previewWidth : listWidth }
}
