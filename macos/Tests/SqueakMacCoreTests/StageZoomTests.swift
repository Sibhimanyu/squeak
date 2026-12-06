import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct StageZoomTests {
    private let content = CGSize(width: 1110, height: 786)

    private func fitted(viewport: CGSize = CGSize(width: 800, height: 500)) -> StageZoom {
        var z = StageZoom()
        z.updateFit(content: content, viewport: viewport)
        return z
    }

    @Test func fitScaleIsTheLimitingSideAndNeverAboveOne() {
        #expect(StageZoom.fitScale(content: CGSize(width: 1000, height: 500), viewport: CGSize(width: 500, height: 500)) == 0.5)
        #expect(StageZoom.fitScale(content: CGSize(width: 500, height: 1000), viewport: CGSize(width: 500, height: 250)) == 0.25)
        #expect(StageZoom.fitScale(content: CGSize(width: 100, height: 100), viewport: CGSize(width: 900, height: 900)) == 1)
    }

    @Test func fitScaleKeepsAMarginOnEverySide() {
        let s = StageZoom.fitScale(content: CGSize(width: 1000, height: 1000), viewport: CGSize(width: 600, height: 600), margin: 50)
        #expect(abs(s - 0.5) < 1e-9)
    }

    @Test func degenerateSizesStayUsable() {
        #expect(StageZoom.fitScale(content: .zero, viewport: CGSize(width: 800, height: 600)) == 1)
        #expect(StageZoom.fitScale(content: content, viewport: .zero) == CanvasZoom.range.lowerBound)
    }

    @Test func aFreshZoomIsTheFitAndReadsItsPercent() {
        let z = fitted()
        #expect(z.isFit)
        #expect(abs(z.scale - 500.0 / 786.0) < 1e-9)
        #expect(z.percentText == "64%")
    }

    @Test func theFitFollowsAResizeUntilThePersonZooms() {
        var z = fitted()
        z.updateFit(content: content, viewport: CGSize(width: 1400, height: 900))
        #expect(z.isFit)
        #expect(z.scale == 1)
        z.zoomIn()
        let chosen = z.scale
        #expect(!z.isFit)
        z.updateFit(content: content, viewport: CGSize(width: 600, height: 400))
        #expect(z.scale == chosen)
    }

    @Test func zoomInAndOutWalkTheCanvasViewersSteps() {
        var z = fitted(viewport: CGSize(width: 555, height: 393))   // exactly half
        #expect(abs(z.scale - 0.5) < 1e-3)
        z.zoomIn()
        #expect(z.scale == 0.6667)
        z.zoomIn()
        #expect(z.scale == 1)
        z.zoomIn()
        #expect(z.scale == 1.5)
        z.zoomOut(); z.zoomOut()
        #expect(z.scale == 0.6667)
    }

    @Test func zoomingStopsAtTheClampOnBothEnds() {
        var z = fitted()
        for _ in 0..<60 { z.zoomIn() }
        #expect(z.scale == CanvasZoom.range.upperBound)
        for _ in 0..<80 { z.zoomOut() }
        #expect(z.scale == CanvasZoom.range.lowerBound)
        z.set(1000)
        #expect(z.scale == CanvasZoom.range.upperBound)
        z.set(0)
        #expect(z.scale == CanvasZoom.range.lowerBound)
    }

    @Test func fitResetsAChosenScale() {
        var z = fitted()
        z.zoomIn(); z.zoomIn()
        #expect(!z.isFit)
        z.fit()
        #expect(z.isFit)
        #expect(z.scale == z.fitScale)
    }

    @Test func choosingTheFitScaleIsTheFit() {
        var z = fitted(viewport: CGSize(width: 1400, height: 900))   // fit is 1
        z.set(2)
        #expect(!z.isFit)
        z.set(1)
        #expect(z.isFit)
    }

    @Test func aPinchScalesFromWhereItBegan() {
        var z = fitted()
        z.pinch(from: 1, magnification: 1.5)
        #expect(z.scale == 1.5)
        z.pinch(from: 1, magnification: 2)    // the same gesture, further on: from the base, not from 1.5
        #expect(z.scale == 2)
        z.pinch(from: 1, magnification: -3)   // a wild value never reaches zero
        #expect(z.scale == CanvasZoom.clamp(0.05))
    }

    @Test func thePercentIsWholeNumbersAndOneDecimalBelowTen() {
        var z = fitted()
        z.set(1.5)
        #expect(z.percentText == "150%")
        z.set(0.05)
        #expect(z.percentText == "5%")
    }
}
