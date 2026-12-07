import Foundation

// DESIGN.md 8.12: the one rail on the right of the Dashboard, the Room and every Duck. Each icon is a tool: Changes, Streams, Files,
// Artifacts, Tasks, Memory (the case is still `notebook`) and the Terminal open the one popout (spec 09: Expand makes it a tab; the Terminal's
// shells belong to the app, so they survive close and Expand). There is no side pane. Pure, so the order, what each icon opens and the room for all six are tested rather than drawn.

public enum RailTool: String, CaseIterable, Identifiable, Sendable {
    case changes, streams, files, artifacts, tasks, notebook, terminal
    /// People and Invite for a Pond: only on the Pond's own pages (never in a Duck's rail), and declared last so `allCases` keeps the six.
    case people
    public var id: String { rawValue }

    /// What picking the icon does.
    public enum Opens: Equatable, Sendable {
        /// The one popout anchored to the icon (spec 09): the tool's list, an item previewed beside it, Expand to a tab.
        case popout
    }

    public var opens: Opens { .popout }

    /// Picking an item in the list previews it inside the popout, which grows. Tasks do not: a Task opens its Duck's thread in the Room.
    /// Memory has no item to pick from: its list fills the popout as it is.
    public var hasPreview: Bool {
        switch self {
        case .changes, .files, .artifacts: true
        case .streams, .tasks, .notebook, .terminal, .people: false
        }
    }

    /// The popout shows Expand: every tool that opens as a popout can become a Pond tab (the Terminal included).
    /// People expands too (its full page is the list with Invite at page size).
    public var canExpand: Bool { opens == .popout }

    public var title: String {
        switch self {
        case .changes: "Changes"
        case .streams: "Streams"
        case .files: "Files"
        case .artifacts: "Canvas"
        case .tasks: "Tasks"
        case .notebook: "Memory"
        case .terminal: "Terminal"
        case .people: "People"
        }
    }

    public var symbol: String {
        switch self {
        case .changes: "plus.forwardslash.minus"
        case .streams: "arrow.triangle.branch"
        case .files: "folder"
        case .artifacts: "photo.on.rectangle"
        case .tasks: "checklist"
        case .notebook: "book.closed"
        case .terminal: "terminal"
        case .people: "person.2"
        }
    }

    /// The seven tools every rail draws, in rail order (Streams second, right after Changes).
    public static var shown: [RailTool] { allCases.filter { $0 != .people } }

    /// The icons a rail draws: a Pond's page adds People (before Memory); a Duck's rail, which follows the Duck, does not.
    public static func shown(pondScope: Bool) -> [RailTool] {
        guard pondScope else { return shown }
        var tools = shown
        tools.insert(.people, at: tools.firstIndex(of: .notebook) ?? tools.endIndex)
        return tools
    }
}

public enum RailMetrics {
    public static let iconSize: Double = 40
    public static let spacing: Double = 6
    public static let topPadding: Double = 8

    /// The rail's height for `icons` icons.
    public static func height(icons: Int) -> Double {
        guard icons > 0 else { return 0 }
        return topPadding + Double(icons) * iconSize + Double(icons - 1) * spacing
    }

    /// All six tools fit a window of this height (the window's minimum content height is 620).
    public static func fits(icons: Int, windowHeight: Double) -> Bool { height(icons: icons) <= windowHeight }
}
