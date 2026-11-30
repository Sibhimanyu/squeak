import Foundation

/// The room a page's top bar leaves at its left for the title bar's own controls: the window's traffic lights (70pt
/// windowed; in full screen nothing at rest and 70pt while revealed), then, while the sidebar is closed, its toggle and
/// the back and forward arrows. Computed here once; every page's top bar reads it (docs/specs/23-ui-polish.md item 2).
public enum TitleBarInset {
    /// The two arrows (28pt each), the 4pt between them, and the 4pt after the toggle.
    public static let arrowsReserve: Double = PaneToggle.size * 2 + 4 + 4
    /// The 4pt between the toggle and the first arrow (or the bar's edge, when the sidebar is open).
    public static let arrowsGap: Double = 4

    /// Where the pane toggle and the arrows start: after the lights' clearance and the bar's own padding.
    private static func start(fullScreen: Bool, lightsRevealed: Bool) -> Double {
        FullScreenLights.clearance(fullScreen: fullScreen, revealed: lightsRevealed) + PaneToggle.barPadding
    }

    /// The x of the arrows' left edge in the window (after the collapsed sidebar's toggle, else after the bar's padding).
    public static func arrowsX(fullScreen: Bool, lightsRevealed: Bool, sidebarShown: Bool) -> Double {
        start(fullScreen: fullScreen, lightsRevealed: lightsRevealed) + (sidebarShown ? 0 : PaneToggle.size) + arrowsGap
    }

    /// What a centre top bar must leave free at its left: nothing while the sidebar is open (the arrows sit in the
    /// sidebar's bar); closed, everything up to the arrows' right edge. `barPadding` is the leading padding the bar
    /// itself already has, which this subtracts.
    public static func leading(fullScreen: Bool, lightsRevealed: Bool, sidebarShown: Bool, barPadding: Double = 0) -> Double {
        guard !sidebarShown else { return 0 }
        return max(0, start(fullScreen: fullScreen, lightsRevealed: lightsRevealed) + PaneToggle.size + arrowsReserve - barPadding)
    }
}
