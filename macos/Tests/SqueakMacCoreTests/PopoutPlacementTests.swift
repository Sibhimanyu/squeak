import CoreGraphics
import Testing
@testable import SqueakMacCore

@Suite struct PopoutPlacementTests {
    /// A right toolbar icon: 40pt wide, near the window's right edge.
    private func icon(y: CGFloat, x: CGFloat = 1380) -> CGRect { CGRect(x: x, y: y, width: 40, height: 40) }

    @Test func opensLeftwardTopAlignedToTheIcon() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = icon(y: 700)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: CGSize(width: 420, height: 560), visible: visible)
        #expect(plan.edge == .leading && !plan.scrolls)
        #expect(plan.frame.maxX == anchor.minX - PopoutPlacement.gap)
        #expect(plan.frame.maxY == anchor.maxY)
        #expect(plan.frame.size == CGSize(width: 420, height: 560))
    }

    @Test func iconNearTheBottomShiftsTheWholePopoutUp() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let plan = PopoutPlacement.plan(anchor: icon(y: 20), desired: CGSize(width: 420, height: 560), visible: visible)
        #expect(plan.frame.minY == PopoutPlacement.margin)
        #expect(plan.frame.height == 560 && !plan.scrolls)
        #expect(visible.contains(plan.frame))
    }

    /// The composer's context ring: a 28pt anchor at the window's bottom, a popover that opens above it (`.top`).
    @Test func topEdgePopoverAtTheBottomKeepsItsFullHeight() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = CGRect(x: 700, y: 24, width: 28, height: 28)
        let desired = CGSize(width: 264, height: 188)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: desired, visible: visible, edge: .top)
        #expect(plan.edge == .top && !plan.scrolls)
        #expect(plan.frame.size == desired)
        #expect(plan.frame.minY == anchor.maxY + PopoutPlacement.gap)
        #expect(visible.contains(plan.frame))
    }

    @Test func topEdgePopoverWithoutRoomAboveFlipsBelowAtFullHeight() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = CGRect(x: 700, y: 840, width: 28, height: 28)
        let desired = CGSize(width: 264, height: 188)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: desired, visible: visible, edge: .top)
        #expect(plan.edge == .bottom && !plan.scrolls)
        #expect(plan.frame.size == desired)
        #expect(plan.frame.maxY == anchor.minY - PopoutPlacement.gap)
    }

    @Test func topEdgePopoverWithRoomNowhereIsShiftedOnScreenNotShrunk() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 300)
        let anchor = CGRect(x: 700, y: 140, width: 28, height: 28)
        let desired = CGSize(width: 264, height: 250)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: desired, visible: visible, edge: .top)
        #expect(plan.frame.size == desired && !plan.scrolls)
        #expect(visible.insetBy(dx: PopoutPlacement.margin, dy: PopoutPlacement.margin).contains(plan.frame))
    }

    @Test func nearTheSideEdgeItShiftsInsteadOfClipping() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = CGRect(x: 1420, y: 24, width: 28, height: 28)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: CGSize(width: 264, height: 188), visible: visible, edge: .top)
        #expect(plan.frame.size == CGSize(width: 264, height: 188))
        #expect(plan.frame.maxX <= visible.maxX - PopoutPlacement.margin)
    }

    @Test func shortWindowShrinksAndScrollsInside() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 400)
        let plan = PopoutPlacement.plan(anchor: icon(y: 300), desired: CGSize(width: 420, height: 560), visible: visible)
        #expect(plan.scrolls)
        #expect(plan.frame.height == 400 - 2 * PopoutPlacement.margin)
        #expect(plan.frame.minY == PopoutPlacement.margin)
    }

    @Test func tallWindowKeepsTheDesiredSize() {
        let visible = CGRect(x: 0, y: 0, width: 1800, height: 2000)
        let plan = PopoutPlacement.plan(anchor: icon(y: 1500, x: 1700), desired: PopoutSize.desired(.terminal), visible: visible)
        #expect(!plan.scrolls)
        #expect(plan.frame.size == CGSize(width: 560, height: 360))
        #expect(visible.contains(plan.frame))
    }

    @Test func narrowWindowFlipsRightThenClamps() {
        // The icon is at the left edge of a narrow frame: there is no room to the left, room to the right.
        let visible = CGRect(x: 0, y: 0, width: 700, height: 900)
        let anchor = CGRect(x: 10, y: 500, width: 40, height: 40)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: CGSize(width: 420, height: 560), visible: visible)
        #expect(plan.edge == .trailing)
        #expect(plan.frame.minX == anchor.maxX + PopoutPlacement.gap)
        #expect(visible.contains(plan.frame))
    }

    @Test func tooNarrowForAnythingShrinksToTheFrame() {
        let visible = CGRect(x: 100, y: 0, width: 300, height: 900)
        let plan = PopoutPlacement.plan(anchor: CGRect(x: 340, y: 500, width: 40, height: 40), desired: CGSize(width: 560, height: 360), visible: visible)
        #expect(plan.scrolls)
        #expect(plan.frame.width == 300 - 2 * PopoutPlacement.margin)
        #expect(visible.contains(plan.frame))
    }

    @Test func belowAndAboveForPickers() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let composer = CGRect(x: 600, y: 40, width: 120, height: 28)
        let above = PopoutPlacement.plan(anchor: composer, desired: CGSize(width: 280, height: 300), visible: visible, edge: .top)
        #expect(above.edge == .top && above.frame.minY == composer.maxY + PopoutPlacement.gap)
        // Asked to open below with no room below: flips above.
        let flipped = PopoutPlacement.plan(anchor: composer, desired: CGSize(width: 280, height: 300), visible: visible, edge: .bottom)
        #expect(flipped.edge == .top)
        #expect(visible.contains(flipped.frame))
    }

    @Test func everyToolHasASaneSize() {
        #expect(PopoutSize.desired(.changes) == CGSize(width: 420, height: 560))
        #expect(PopoutSize.desired(.files) == CGSize(width: 420, height: 560))
        #expect(PopoutSize.desired(.terminal) == CGSize(width: 560, height: 360))
        for tool in RailTool.allCases { #expect(PopoutSize.desired(tool).width >= 360 && PopoutSize.desired(tool).height >= 360) }
    }

    @Test func headerStatusIsShort() {
        #expect(PopoutStatus.line(.changes, count: 42) == "42 files")
        #expect(PopoutStatus.line(.changes, count: 1) == "1 file")
        #expect(PopoutStatus.line(.changes, count: 0) == "No changes")
        #expect(PopoutStatus.line(.files, count: 5) == nil)
        #expect(PopoutStatus.line(.artifacts, count: 12) == "12 items")
        #expect(PopoutStatus.line(.artifacts, count: 1) == "1 item")
        #expect(PopoutStatus.line(.artifacts, count: 0) == nil)
        #expect(PopoutStatus.line(.changes, count: nil) == nil)
    }
}
