import Foundation

/// Where a click on an item goes (ADR 0014): the default is the Room and the Stage; a tab is an opt-in pin. Pure: the views read
/// the modifier keys and carry the answer out.
///
/// - A plain click: a Duck zooms in its Room; a canvas, artifact, diff or file opens the Stage; a tool or Memory item (no full view
///   of its own yet) stays a pin.
/// - ⌘-click, or "Open as tab" from a context menu or a ⋯ menu: the item becomes a pin, whatever it is.
public enum PinRoute: Equatable, Sendable {
    case pin
    case zoomDuck
    case stage

    public static func forClick(command: Bool, item: TabItem) -> PinRoute {
        if command { return .pin }
        switch item.kind {
        case .duck: return .zoomDuck
        default: return StageRouting.opensInStage(item) ? .stage : .pin
        }
    }

    /// The Duck-open entries that are a person's click (a row, a card, a chip). Restores, back/forward and keyboard steps are not:
    /// a ⌘ held at the wrong moment must not pin a Duck there.
    public static func isClickEntry(_ entry: DuckOpenEntry) -> Bool {
        ["sidebarRow", "sidebarWorkspace", "streamDucks", "homeCard", "homeContinue", "dashboardStreamDucks", "dashboardRow", "room"]
            .contains(entry.word)
    }

    /// The pin a ⌘-click on a Duck makes, or nil when this entry is not a click or ⌘ is not held.
    public static func duckPin(command: Bool, entry: DuckOpenEntry, session: String) -> TabItem? {
        guard command, isClickEntry(entry) else { return nil }
        return .duck(session: session)
    }
}
