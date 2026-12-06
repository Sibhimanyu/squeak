import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct StageMotionTests {
    // MARK: Chip geometry

    @Test func chipIdsAreUniquePerCardAndKind() {
        let a = StageChipID.artifact(cardId: "c1", artifactId: "x")
        #expect(a != StageChipID.artifact(cardId: "c2", artifactId: "x"))
        #expect(a != StageChipID.file(cardId: "c1", path: "x"))
        #expect(a == StageChipID.artifact(cardId: "c1", artifactId: "x"))
    }

    @Test func theLayerGrowsOnlyOutOfAChipThatIsOnScreen() {
        let id = StageChipID.artifact(cardId: "c", artifactId: "a")
        #expect(StageGeometry.growsFromChip(chip: id, mounted: [id]))
        #expect(!StageGeometry.growsFromChip(chip: id, mounted: []))
        #expect(!StageGeometry.growsFromChip(chip: nil, mounted: [id]))
    }

    @Test func escShrinksOntoTheChipWhileItIsOnScreenElseFades() {
        let id = StageChipID.artifact(cardId: "c", artifactId: "a")
        #expect(StageGeometry.leaving(chip: id, mounted: [id]) == .shrink)
        // The chip scrolled away (or the Room's row is gone): a fade.
        #expect(StageGeometry.leaving(chip: id, mounted: []) == .fade)
        #expect(StageGeometry.leaving(chip: nil, mounted: [id]) == .fade)
    }

    @Test func theLayerFollowsTheChipOnlyWhileItShrinksHome() {
        let id = "chip"
        for phase in [StageState.Phase.opening, .open] {
            #expect(StageGeometry.layerIsSource(phase: phase, chip: id, mounted: [id]))
        }
        #expect(!StageGeometry.layerIsSource(phase: .closing, chip: id, mounted: [id]))
        // No chip on screen: always its own source, so it stays put and fades.
        #expect(StageGeometry.layerIsSource(phase: .closing, chip: id, mounted: []))
        #expect(StageGeometry.layerIsSource(phase: .closing, chip: nil, mounted: []))
    }

    // MARK: The bar grows into the drawer

    @Test func theCardGrowsFromTheBarToTheDrawerAndNothingResizesTheChat() {
        let window = 800.0, chrome = 130.0
        #expect(StageMorph.chatHeight(fraction: 0, window: window, chrome: chrome) == 0)
        let final = StageMorph.finalChatHeight(window: window, chrome: chrome)
        #expect(final == 800 * 0.45 - 130)
        #expect(StageMorph.chatHeight(fraction: StageDrawer.fraction, window: window, chrome: chrome) == final)
        // The card (chrome + chat) is exactly the drawer's height when open.
        #expect(chrome + final == window * StageDrawer.fraction)
        let mid = StageMorph.chatHeight(fraction: StageDrawer.fraction / 2, window: window, chrome: chrome)
        #expect(abs(mid - final / 2) < 0.0001)
    }

    @Test func theMorphNeverGoesPastClosedOrOpen() {
        #expect(StageMorph.progress(fraction: -1) == 0)
        #expect(StageMorph.progress(fraction: 5) == 1)
        #expect(StageMorph.progress(fraction: .nan) == 0)
        #expect(StageMorph.finalChatHeight(window: 100, chrome: 500) == 0)
        #expect(StageMorph.chatHeight(fraction: 0.2, window: 100, chrome: 500) == 0)
    }

    @Test func theCardFollowsTheFingerAndSettlesOnTheDrawerRule() {
        let window = 800.0
        // Closed, dragged up by 10% of the window: the card is a fifth open ... 0.1 of the way of 0.45.
        let live = StageMorph.fraction(drawer: .closed, dragTranslation: -80, window: window)
        #expect(abs(live - 0.1) < 0.0001)
        // Dragged down past closed or up past open stays in range.
        #expect(StageMorph.fraction(drawer: .closed, dragTranslation: 300, window: window) == 0)
        #expect(StageMorph.fraction(drawer: .closed, dragTranslation: -900, window: window) == StageDrawer.fraction)
        // Open, dragged down: shrinks with the finger.
        let down = StageMorph.fraction(drawer: .open, dragTranslation: 80, window: window)
        #expect(abs(down - 0.35) < 0.0001)
        // No finger: the resting fraction.
        #expect(StageMorph.fraction(drawer: .open, dragTranslation: nil, window: window) == StageDrawer.fraction)
        #expect(StageMorph.fraction(drawer: .closed, dragTranslation: nil, window: window) == 0)
    }

    @Test func theWorkStepsBackInStepWithTheCard() {
        let window = 800.0
        #expect(StageMorph.workInset(fraction: 0, window: window, gap: 24) == 0)
        #expect(StageMorph.workInset(fraction: StageDrawer.fraction, window: window, gap: 24) == 800 * 0.45 + 24)
        let half = StageMorph.workInset(fraction: StageDrawer.fraction / 2, window: window, gap: 24)
        #expect(abs(half - (800 * 0.45 + 24) / 2) < 0.0001)
    }

    // MARK: The toolbar

    @Test func theIconOfTheCurrentKindIsSelectedWhileTheStageShows() {
        let canvas = StageWork.artifact(pond: "p", path: "/a.canvas")
        #expect(StageRailHighlight.isSelected(.artifacts, work: canvas, stageUp: true))
        #expect(!StageRailHighlight.isSelected(.changes, work: canvas, stageUp: true))
        #expect(!StageRailHighlight.isSelected(.files, work: canvas, stageUp: true))
        let diff = StageWork.changes(session: "s", path: nil, stream: nil)
        #expect(StageRailHighlight.isSelected(.changes, work: diff, stageUp: true))
        #expect(!StageRailHighlight.isSelected(.artifacts, work: diff, stageUp: true))
        #expect(StageRailHighlight.isSelected(.files, work: .file(root: "/r", path: "a"), stageUp: true))
    }

    @Test func aToolIsSelectedOnlyWhenItIsTheWork() {
        #expect(StageRailHighlight.isSelected(.terminal, work: .tool(.terminal), stageUp: true))
        #expect(!StageRailHighlight.isSelected(.notebook, work: .tool(.terminal), stageUp: true))
        // A list stands in for its kind.
        #expect(StageRailHighlight.isSelected(.changes, work: .tool(.changes), stageUp: true))
        #expect(!StageRailHighlight.isSelected(.terminal, work: .artifact(pond: "p", path: "x"), stageUp: true))
    }

    @Test func nothingIsSelectedWithNoStage() {
        #expect(!StageRailHighlight.isSelected(.artifacts, work: .artifact(pond: "p", path: "x"), stageUp: false))
        #expect(!StageRailHighlight.isSelected(.artifacts, work: nil, stageUp: true))
    }

    // MARK: Chips

    @Test func aPlainClickOpensTheStageAndCommandPins() {
        #expect(StageChipClick.forClick(command: false) == .stage)
        #expect(StageChipClick.forClick(command: true) == .pin)
    }

    @Test func anEditedFileChipOpensTheDucksChangesAndAReadFileStaysALabel() {
        let edited = WorkFile(path: "A.swift", edited: true)
        let entry = StageRouting.entry(.roomFileChip(edited, duckSessionKey: "claude-squeak:s1"), context: StageContext(roomShown: true))
        #expect(entry == StageEntry(.changes(session: "claude-squeak:s1", path: nil, stream: nil), origin: .room))
        #expect(StageRouting.entry(.roomFileChip(WorkFile(path: "A.swift", edited: false), duckSessionKey: "k"), context: StageContext()) == nil)
        #expect(StageRouting.entry(.roomFileChip(edited, duckSessionKey: ""), context: StageContext()) == nil)
    }
}
