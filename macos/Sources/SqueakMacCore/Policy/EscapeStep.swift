import Foundation

// DESIGN.md 8.12, Esc: step back one level; it leaves full screen only when there is nothing left to close. Popovers, menus, suggestion lists (@ and /),
// sheets and inline editors handle Esc themselves before the window sees it (rung 1, kept first); what reaches the window is
// decided here (a rail popout is a popover: it takes Esc itself, so it never reaches this), pure, so the key's behaviour is tested rather than discovered.

/// What the window does with an Esc nobody else took.
public enum EscapeStep: Equatable, Sendable {
    /// Nothing, but the key is still swallowed (the window is not full screen, or an overlay owns the key).
    case nothing
    /// Nothing is left to close and the window is full screen: leave full screen, the one time Esc does.
    case leaveFullScreen
    /// An item (a pinned tab, an expanded tool) is up: back to the page underneath, where the person came from.
    case leaveItem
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
        /// The Room with a card zoomed into its Duck's chat: Esc closes the zoom before it leaves the Room.
        case roomZoomed
        /// A pinned item (file, diff, artifact, tool, Memory, Terminal) is the centre: Esc goes back to the page underneath.
        case item
        /// Settings, Usage, composing, Archived: Esc does nothing here.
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
    ///
    /// The chain is `closing(...)`, the layers from the top down: Stage drawer, Stage, then the page's own step. A new layer
    /// (the Room's thread panel) is one more input and one more line in `closing`, placed where it sits in the stack (the thread
    /// panel is above the page and below the Stage). Only when the chain returns `.nothing` and the window is full screen does Esc
    /// leave full screen; a layer that closes something never does.
    public static func step(
        overlayOpen: Bool, page: Page, turnRunning: Bool, stage: Stage = .closed, fullScreen: Bool = false, thread: Bool = false
    ) -> EscapeStep {
        guard !overlayOpen else { return .nothing }
        let layer = closing(page: page, stage: stage, thread: thread)
        if layer == .nothing, fullScreen { return .leaveFullScreen }
        return layer
    }

    /// The layers from the top down; the first one that has something to close wins.
    private static func closing(page: Page, stage: Stage, thread: Bool) -> EscapeStep {
        // The Stage covers the page: its drawer closes first, then the Stage, before the Room's unzoom or any page step.
        switch stage {
        case .drawerOpen: return .closeStageDrawer
        case .open: return .closeStage
        case .closed: break
        }
        // The Room's Duck thread panel sits above the page and below the Stage: it closes before any page step.
        if thread { return .closeThread }
        switch page {
        case .duckChat: return .toRoom
        case .room: return .toDashboard
        case .roomZoomed: return .unzoom
        case .item: return .leaveItem
        case .dashboard, .other: return .nothing
        }
    }
}
