import Foundation

/// Where the Stage was opened from, and so where Esc returns to.
public enum StageOrigin: Sendable, Equatable {
    case room
    /// A Duck's zoomed chat in the Room: closing the Stage re-zooms that Duck.
    case zoom(sessionKey: String)
    case dashboard
    /// A chat page outside the Room.
    case chat(sessionKey: String)
}

/// What Esc did, so the app can carry it out.
public enum StageEscape: Sendable, Equatable {
    /// The drawer closed; the Stage stays.
    case closedDrawer
    /// The Stage is closing: go back to the origin (`.zoom(key)` means re-zoom that Duck).
    case closed(StageOrigin)
    /// Nothing is open (or the Stage is already closing): the window's own Esc rule goes on.
    case nothing
}

/// The Duck's chat drawer under the work: closed, or open at `fraction` of the Stage's height.
public enum StageDrawer: Sendable, Equatable {
    case closed, open

    /// How much of the Stage's height the open drawer takes.
    public static let fraction = 0.45
    /// A drag must travel this share of the Stage's height to change the drawer.
    public static let dragThreshold = 0.12

    public var isOpen: Bool { self == .open }

    /// The fraction the drawer rests at.
    public var restingFraction: Double { isOpen ? Self.fraction : 0 }

    /// Where the drawer settles when a drag of the bar ends. `translation` is vertical points, negative upward. A closed drawer opens
    /// when dragged up past the threshold; an open one closes when dragged down past it; anything shorter springs back.
    public func dragEnded(translation: Double, height: Double) -> StageDrawer {
        guard translation.isFinite, height.isFinite, height > 0 else { return self }
        let moved = translation / height
        switch self {
        case .closed: return moved <= -Self.dragThreshold ? .open : .closed
        case .open: return moved >= Self.dragThreshold ? .closed : .open
        }
    }

    /// The fraction the drawer shows while the finger is down, so the bar follows it. Never beyond closed or fully open.
    public func liveFraction(dragging translation: Double, height: Double) -> Double {
        guard translation.isFinite, height.isFinite, height > 0 else { return restingFraction }
        return min(Self.fraction, max(0, restingFraction - translation / height))
    }
}

/// The Stage's whole state: whether it is up, its work, where it came from, the Duck on its bar, the drawer. The view animates on
/// `phase` first and loads the work on the next turn (the zoom's rule). Mutations return what the app must carry out.
public struct StageState: Sendable, Equatable {
    public enum Phase: Sendable, Equatable { case idle, opening, open, closing }

    /// What `open` did.
    public enum Opened: Sendable, Equatable {
        /// The Stage came up.
        case opened
        /// It was already up: the work changed, the first origin stayed.
        case replaced
    }

    public private(set) var phase: Phase = .idle
    public private(set) var work: StageWork?
    public private(set) var origin: StageOrigin?
    /// The Duck on the bar (its session key); nil means no bar, the work alone.
    public private(set) var duckSessionKey: String?
    public private(set) var drawer: StageDrawer = .closed
    /// The last work of each kind shown, kept for a toolbar icon to come back to.
    public private(set) var lastWorkByKind: [StageKind: StageWork] = [:]

    public init() {}

    /// Up or on its way up. A closing Stage is not open (opening again starts fresh).
    public var isOpen: Bool { phase == .opening || phase == .open }
    /// The layer is drawn (opening, open or closing).
    public var showsLayer: Bool { phase != .idle }
    /// The work may load: only once the opening turn has passed.
    public var loadsWork: Bool { phase == .open }
    /// The drawer is open (it can only be, with the Stage up and a Duck to hold its chat).
    public var drawerIsOpen: Bool { isOpen && drawer.isOpen }

    public func lastWork(_ kind: StageKind) -> StageWork? { lastWorkByKind[kind] }

    // MARK: Transitions

    /// Opens `work`. While the Stage is up the work is replaced and the FIRST origin stays (Esc always goes back to where the
    /// person started). `duck` is the session on the bar; a replacing open with none keeps the Duck already there.
    @discardableResult
    public mutating func open(_ work: StageWork, origin: StageOrigin, duck: String?) -> Opened {
        let duck = duck.flatMap { $0.isEmpty ? nil : $0 }
        remember(work)
        if isOpen {
            self.work = work
            if let duck { duckSessionKey = duck }
            foldDrawerWithoutBar()
            return .replaced
        }
        self.work = work; self.origin = origin; duckSessionKey = duck; drawer = .closed; phase = .opening
        return .opened
    }

    /// A toolbar icon: back to the last work of that kind, else the kind's rail tool (its list). False when the Stage is not up.
    @discardableResult
    public mutating func switchKind(_ kind: StageKind) -> Bool {
        guard isOpen else { return false }
        let next = lastWorkByKind[kind] ?? .tool(kind.railTool)
        work = next
        remember(next)
        foldDrawerWithoutBar()
        return true
    }

    /// A rail tool's icon: its kind's last work, else that tool's list.
    @discardableResult
    public mutating func switchTool(_ tool: RailTool) -> Bool {
        guard isOpen else { return false }
        let kind = StageKind(railTool: tool)
        let next: StageWork
        if kind == .tool {
            next = .tool(tool)
        } else {
            next = lastWorkByKind[kind] ?? .tool(tool)
        }
        work = next
        remember(next)
        foldDrawerWithoutBar()
        return true
    }

    /// The prompt bar (and so its drawer) is only on an artifact: a work with none folds the drawer away.
    private mutating func foldDrawerWithoutBar() {
        if let work, !StagePromptBarPlan.shows(work) { drawer = .closed }
    }

    /// The Duck on the bar changed (another chat took over, or the Pond's active Duck did). Closes the drawer when none is left.
    public mutating func setDuck(_ sessionKey: String?) {
        duckSessionKey = sessionKey.flatMap { $0.isEmpty ? nil : $0 }
        if duckSessionKey == nil { drawer = .closed }
    }

    /// Cmd-Up: opens the drawer. False when the Stage is down, has no Duck to chat with, or shows work with no prompt bar.
    @discardableResult
    public mutating func openDrawer() -> Bool {
        guard isOpen, duckSessionKey != nil, let work, StagePromptBarPlan.shows(work) else { return false }
        drawer = .open
        return true
    }

    /// Cmd-Down: closes the drawer. False when it was not open.
    @discardableResult
    public mutating func closeDrawer() -> Bool {
        guard drawer.isOpen else { return false }
        drawer = .closed
        return true
    }

    /// A bar drag ended: the drawer follows the drag rule.
    public mutating func dragEnded(translation: Double, height: Double) {
        guard isOpen, duckSessionKey != nil else { return }
        drawer = drawer.dragEnded(translation: translation, height: height)
    }

    /// Esc: the drawer closes first; else the Stage closes and the origin comes back.
    public mutating func escape() -> StageEscape {
        if isOpen, closeDrawer() { return .closedDrawer }
        if let origin = close() { return .closed(origin) }
        return .nothing
    }

    /// Closes the Stage; returns the origin to go back to (nil when it was not up). The work stays until `settle`, so it can animate out.
    @discardableResult
    public mutating func close() -> StageOrigin? {
        guard isOpen, let origin else { return nil }
        drawer = .closed
        phase = .closing
        return origin
    }

    /// The animation finished: opening becomes open, closing clears everything but the per-kind memory.
    public mutating func settle() {
        switch phase {
        case .opening: phase = .open
        case .closing: dismiss()
        case .idle, .open: break
        }
    }

    /// The Stage leaves with no animation (the person went to another Pond or page).
    public mutating func dismiss() { phase = .idle; work = nil; origin = nil; duckSessionKey = nil; drawer = .closed }

    /// The window's Esc rule input.
    public var escapeState: EscapeRule.Stage { drawerIsOpen ? .drawerOpen : (isOpen ? .open : .closed) }

    /// A list of Changes, Files or Artifacts is the placeholder for its kind, not a work of kind `.tool`: it is not remembered.
    private mutating func remember(_ work: StageWork) {
        if case .tool(let tool) = work, StageKind(railTool: tool) != .tool { return }
        // A Stream's page is a page of its own, never what a toolbar icon switches back to.
        if case .stream = work { return }
        lastWorkByKind[work.kind] = work
    }
}
