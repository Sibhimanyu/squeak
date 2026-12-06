import Foundation

// DESIGN.md 8.12, Esc: step back one level. It never leaves full screen. Popovers, menus, suggestion lists (@ and /),
// sheets and inline editors handle Esc themselves before the window sees it (rung 1, kept first); what reaches the window is
// decided here (a rail popout is a popover: it takes Esc itself, so it never reaches this), pure, so the key's behaviour is tested rather than discovered.

/// What the window does with an Esc nobody else took.
public enum EscapeStep: Equatable, Sendable {
    /// Nothing, but the key is still swallowed: Esc never exits full screen.
    case nothing
    /// A Duck's chat: go to the Pond's Room.
    case toRoom
    /// The Room: go to the Pond's Dashboard.
    case toDashboard
    /// The Room with a Duck thread panel open: close the panel (the Room stays).
    case closeThread
    /// The Room zoomed into a card's chat: close the zoom, back to the card (`RoomZoom.escape` says how).
    case unzoom
    /// The Stage's chat drawer is open: close the drawer, the Stage stays.
    case closeStageDrawer
    /// The Stage is open: close it (`StageState.escape()` says where it returns to).
    case closeStage
}

public enum EscapeRule {
    /// Where the person is.
    public enum Page: Equatable, Sendable {
        case duckChat, room, dashboard
        /// The Room with a Duck thread panel open: Esc closes the panel before anything else in the Room.
        case roomThread
        /// The Room with a card zoomed into its Duck's chat: Esc closes the zoom before it leaves the Room.
        case roomZoomed
        /// Settings, Usage, composing, Archived, an artifact page: Esc does nothing here.
        case other
    }

    /// The Stage's state, as far as Esc cares. It sits above every page, so it is asked before the page.
    public enum Stage: Equatable, Sendable {
        case closed
        case open
        case drawerOpen
    }

    /// The first rung that applies wins. `overlayOpen` (a sheet or anything else that owns Esc) comes first and leaves the key to
    /// it. Esc is not bound to stopping a turn or clearing the
    /// composer anywhere, so `turnRunning` and a draft never change the step: a draft is kept per Duck and survives the move.
    public static func step(
        overlayOpen: Bool, page: Page, turnRunning: Bool, stage: Stage = .closed
    ) -> EscapeStep {
        guard !overlayOpen else { return .nothing }
        // The Stage covers the page: its drawer closes first, then the Stage, before the Room's unzoom or any page step.
        switch stage {
        case .drawerOpen: return .closeStageDrawer
        case .open: return .closeStage
        case .closed: break
        }
        switch page {
        case .duckChat: return .toRoom
        case .room: return .toDashboard
        case .roomThread: return .closeThread
        case .roomZoomed: return .unzoom
        case .dashboard, .other: return .nothing
        }
    }
}
