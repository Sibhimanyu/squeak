import Testing
@testable import SqueakMacCore

@Suite struct PaneWidthsTests {
    @Test func clampsToRanges() {
        #expect(PaneWidths.clamp(100, PaneWidths.sidebarRange, fallback: 256) == 200)
        #expect(PaneWidths.clamp(900, PaneWidths.sidebarRange, fallback: 256) == 360)
        #expect(PaneWidths.clamp(300, PaneWidths.inspectorRange, fallback: 320) == 300)
        #expect(PaneWidths.clamp(900, PaneWidths.inspectorRange, fallback: 320) == 560)
    }

    @Test func unsetOrBrokenStoredWidthFallsBack() {
        #expect(PaneWidths.clamp(0, PaneWidths.sidebarRange, fallback: 256) == 256)
        #expect(PaneWidths.clamp(.nan, PaneWidths.inspectorRange, fallback: 320) == 320)
    }

}
