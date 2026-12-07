import Foundation

// How the Stage moves, decided here so a test can pin it and the views only place it (DESIGN.md: surfaces decide nothing):
// the chip a work grew from, whether Esc shrinks back onto it, the prompt bar growing into the chat drawer, and which toolbar
// icon stands for the work on the Stage.

/// The identity of a chip on a Room card that can open the Stage, so the layer can grow out of its frame and back. One card can
/// hold the same file twice (or two cards the same artifact), so the card is part of the id.
public enum StageChipID {
    public static func artifact(cardId: String, artifactId: String) -> String { make(cardId, "a", artifactId) }
    public static func file(cardId: String, path: String) -> String { make(cardId, "f", path) }

    private static func make(_ card: String, _ kind: String, _ key: String) -> String { "stage-chip:\(card)\u{1F}\(kind):\(key)" }
}

/// Where the Stage's layer gets its frame from, and what Esc does with it.
public enum StageGeometry {
    /// What the layer does as it leaves.
    public enum Leaving: Sendable, Equatable {
        /// Shrinks back onto the chip it grew from.
        case shrink
        /// Fades in place: there is no chip, or it is no longer on screen.
        case fade
    }

    /// The layer grows out of a chip only when the open named one and that chip is on screen now.
    public static func growsFromChip(chip: String?, mounted: Set<String>) -> Bool {
        chip.map(mounted.contains) ?? false
    }

    /// Esc: onto the chip when it is still on screen, else a fade.
    public static func leaving(chip: String?, mounted: Set<String>) -> Leaving {
        growsFromChip(chip: chip, mounted: mounted) ? .shrink : .fade
    }

    /// The layer is the geometry source while it opens and stays up; while it shrinks back the chip is, and the layer follows it
    /// home. With no chip on screen the layer is always its own source.
    public static func layerIsSource(phase: StageState.Phase, chip: String?, mounted: Set<String>) -> Bool {
        guard growsFromChip(chip: chip, mounted: mounted) else { return true }
        return phase != .closing
    }
}

/// The prompt bar and the chat drawer are ONE card that grows from the bar to the drawer's height. The chat sits in a region of
/// this height, laid out at its final size and only revealed by the growing frame; the work above steps back by `workInset`.
public enum StageMorph {
    /// How far the card has grown, 0 (the bar) to `StageDrawer.fraction` (the drawer): the drawer's resting fraction, or while the
    /// finger is down the live one, so the card follows it.
    public static func fraction(drawer: StageDrawer, dragTranslation: Double?, window: Double) -> Double {
        guard let dragTranslation else { return drawer.restingFraction }
        return drawer.liveFraction(dragging: dragTranslation, height: window)
    }

    /// 0 at the bar, 1 at the full drawer.
    public static func progress(fraction: Double) -> Double {
        guard fraction.isFinite else { return 0 }
        return min(1, max(0, fraction / StageDrawer.fraction))
    }

    /// The chat region's height. The whole card is `chrome` (the rows that are always there: handle, Duck line, composer) plus this,
    /// so at the full drawer the card is exactly `window * StageDrawer.fraction`.
    public static func chatHeight(fraction: Double, window: Double, chrome: Double) -> Double {
        progress(fraction: fraction) * finalChatHeight(window: window, chrome: chrome)
    }

    /// The chat region's height when the drawer is fully open: the size the chat is laid out at, always.
    public static func finalChatHeight(window: Double, chrome: Double) -> Double {
        guard window.isFinite, chrome.isFinite else { return 0 }
        return max(0, window * StageDrawer.fraction - chrome)
    }

    /// The room the work gives up at the bottom: nothing at the bar (it floats over the work), the full card plus its gap at the
    /// drawer, in step with the card in between.
    public static func workInset(fraction: Double, window: Double, gap: Double) -> Double {
        guard window.isFinite, gap.isFinite else { return 0 }
        return progress(fraction: fraction) * (window * StageDrawer.fraction + gap)
    }
}

/// The right toolbar's highlight while the Stage shows.
public enum StageRailHighlight {
    /// The icon of the Stage's current kind is selected. Changes, Files and Canvas are the icons of their kinds; any other tool is
    /// selected only when the Stage shows that very tool.
    public static func isSelected(_ tool: RailTool, work: StageWork?, stageUp: Bool) -> Bool {
        guard stageUp, let work else { return false }
        let kind = StageKind(railTool: tool)
        // A list (`.tool(.changes)`) stands in for its kind until the Stage has an item of it.
        if case .tool(let shown) = work { return kind == .tool ? shown == tool : StageKind(railTool: shown) == kind }
        // A Stream's page lights the Streams icon only.
        if case .stream = work { return tool == .streams }
        return work.kind == kind
    }
}

/// What a click on a Room card's chip does (ADR 0014): plain opens the Stage, ⌘-click pins the work as a tab.
public enum StageChipClick: Sendable, Equatable {
    case stage, pin

    public static func forClick(command: Bool) -> StageChipClick { command ? .pin : .stage }
}
