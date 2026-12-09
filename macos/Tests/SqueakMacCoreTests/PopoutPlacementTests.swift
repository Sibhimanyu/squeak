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

    @Test func topEdgePopoverWithoutRoomAboveFlipsBelowAtFullHeight() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = CGRect(x: 700, y: 840, width: 28, height: 28)
        let desired = CGSize(width: 264, height: 188)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: desired, visible: visible, edge: .top)
        #expect(plan.edge == .bottom && !plan.scrolls)
        #expect(plan.frame.size == desired)
        #expect(plan.frame.maxY == anchor.minY - PopoutPlacement.gap)
    }

    @Test func nearTheSideEdgeItShiftsInsteadOfClipping() {
        let visible = CGRect(x: 0, y: 0, width: 1440, height: 900)
        let anchor = CGRect(x: 1420, y: 24, width: 28, height: 28)
        let plan = PopoutPlacement.plan(anchor: anchor, desired: CGSize(width: 264, height: 188), visible: visible, edge: .top)
        #expect(plan.frame.size == CGSize(width: 264, height: 188))
        #expect(plan.frame.maxX <= visible.maxX - PopoutPlacement.margin)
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

}
