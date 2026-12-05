import Foundation

// DESIGN.md 8.10: the right zone always shows a tab strip, so whatever it shows is a tab and a terminal can always be
// added. Beside a duck's stream the first tab is the panel the zone showed before. Pure: the views feed state in and draw
// what comes back.

/// One tab in the right zone's strip.
public enum RightTab: Hashable, Sendable {
    /// What the pond's ducks made to look at (shown files and design files); opened from the "+".
    case artifacts
    case terminal(UUID)
    /// A dockable panel the stream's zone already holds (Code, Thread, ...).
    case panel(DockPanel)

    public var title: String {
        switch self {
        case .artifacts: return "Artifacts"
        case .terminal: return "Terminal"
        case .panel(let p): return p.title
        }
    }

    /// An SF Symbol name.
    public var symbol: String {
        switch self {
        case .artifacts: return "photo.on.rectangle"
        case .terminal: return "terminal"
        case .panel(let p): return p.symbol
        }
    }
}

/// Where the strip is drawn: beside a duck's stream with the panels the zone holds.
public enum InspectorContext: Equatable, Sendable {
    case stream(panels: [DockPanel])
}

/// What the "+" offers; the first is what a plain click does.
public enum InspectorPlusItem: String, CaseIterable, Sendable {
    case newTerminal, files, code, artifacts

    public var title: String {
        switch self {
        case .newTerminal: return "New terminal"
        case .files: return "Files"
        case .code: return "Code"
        case .artifacts: return "Artifacts"
        }
    }

    public var symbol: String {
        switch self {
        case .newTerminal: return "terminal"
        case .files: return "folder"
        case .code: return DockPanel.code.symbol
        case .artifacts: return "photo.on.rectangle"
        }
    }
}

public struct InspectorStrip: Equatable, Sendable {
    public var tabs: [RightTab]
    public var selected: RightTab?
    /// The tab that cannot be closed or dragged out: always the first.
    public var pinned: RightTab?

    /// The strip for a context. `terminals` are the shells placed in the right zone; `selectedTerminal` is the shown one.
    /// The strip is never empty: the first panel the zone holds is first (Code when it holds none), with the pinned
    /// Artifacts tab right after it.
    public static func make(
        context: InspectorContext, terminals: [UUID] = [],
        selectedTerminal: UUID? = nil, selectedPanel: DockPanel? = nil, artifactsSelected: Bool = false, peopleOnly: Bool = false
    ) -> InspectorStrip {
        var tabs: [RightTab] = []
        switch context {
        case .stream(let panels):
            let shown = panels.filter { $0 != .terminal }
            tabs = (shown.isEmpty ? [.code] : shown).map { .panel($0) }
            // Artifacts sits right after the first panel, pinned (a remote pond's lists the owner's outputs).
            tabs.insert(.artifacts, at: 1)
        }
        tabs += terminals.map { .terminal($0) }
        let pinned = tabs[0]
        var selected = tabs[0]
        if let t = selectedTerminal, terminals.contains(t) { selected = .terminal(t) }
        else if artifactsSelected, tabs.contains(.artifacts) { selected = .artifacts }
        else if let p = selectedPanel, tabs.contains(.panel(p)) { selected = .panel(p) }
        return InspectorStrip(tabs: tabs, selected: selected, pinned: pinned)
    }

    /// Pinned: no close button, and it cannot be dragged out of the strip.
    public func isPinned(_ tab: RightTab) -> Bool { pinned != nil && (tab == pinned || tab == .artifacts) }
    public func isClosable(_ tab: RightTab) -> Bool { !isPinned(tab) }
    public func isDraggable(_ tab: RightTab) -> Bool { !isPinned(tab) }

    /// The "+" menu. Files and Code are panels of the zone, so they are always offered.
    public static func plusItems() -> [InspectorPlusItem] {
        InspectorPlusItem.allCases.filter { $0 != .artifacts }  // Artifacts is always in the strip
    }
    public static let plusDefault = InspectorPlusItem.newTerminal
}

public enum InspectorKeys {
    /// ⌘T while the keys are in the right zone (its terminal) makes a terminal tab there; anywhere else it stays a chat.
    public static func newTab(focusedZone: DockZone?) -> FocusAction {
        focusedZone == .right ? .newTerminal : .newThread
    }
}
