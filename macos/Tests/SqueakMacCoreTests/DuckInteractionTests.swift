import Foundation
import Testing
@testable import SqueakMacCore

// Slice 27.6 (spec 27): the floating duck's pointer reactions: hover lean, click squish, drag tilt, release wobble.

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }

@Suite struct DuckInteractionTests {
    @Test func restingDuckIsIdentity() {
        let i = DuckInteraction()
        #expect(i.frame(now: t0, reduceMotion: false) == DuckFrame())
        #expect(i.busyUntil(now: t0) == nil)
    }

    @Test func hoverLeansTowardThePointerAndBack() {
        var i = DuckInteraction()
        i.hover(offsetX: 30, now: t0)
        #expect(i.frame(now: t0, reduceMotion: false).rotation == 0)
        let full = i.frame(now: at(DuckInteraction.leanDuration), reduceMotion: false)
        #expect(full.rotation == 9)
        #expect(full.offsetX == 5)
        let mid = i.frame(now: at(DuckInteraction.leanDuration / 2), reduceMotion: false)
        #expect(mid.rotation > 0 && mid.rotation < 9)
        i.hoverEnded(now: at(1))
        #expect(i.frame(now: at(1 + DuckInteraction.leanDuration), reduceMotion: false).rotation == 0)
    }

    @Test func leanFollowsWhichSideAndHowFar() {
        var i = DuckInteraction()
        i.hover(offsetX: -15, now: t0)
        let f = i.frame(now: at(1), reduceMotion: false)
        #expect(f.rotation == -4.5)
        #expect(f.offsetX == -2.5)
        i.hover(offsetX: -500, now: at(1))
        #expect(i.frame(now: at(2), reduceMotion: false).rotation == -9)
    }

    @Test func aTremblingPointerDoesNotRestartTheEase() {
        var i = DuckInteraction()
        i.hover(offsetX: 20, now: t0)
        let rev = i.revision
        i.hover(offsetX: 20.4, now: at(0.1))
        #expect(i.revision == rev)
    }

    @Test func clickSquishesWideThenTallThenRests() {
        var i = DuckInteraction()
        i.clicked(now: t0)
        let wide = i.frame(now: at(0.144), reduceMotion: false)
        #expect(abs(wide.scaleX - 1.14) < 1e-9 && abs(wide.scaleY - 0.82) < 1e-9)
        let tall = i.frame(now: at(0.336), reduceMotion: false)
        #expect(abs(tall.scaleX - 0.96) < 1e-9 && abs(tall.scaleY - 1.07) < 1e-9)
        #expect(i.frame(now: at(DuckInteraction.squishDuration), reduceMotion: false) == DuckFrame())
        #expect(i.busyUntil(now: at(0.2)) == at(DuckInteraction.squishDuration))
        #expect(i.busyUntil(now: at(1)) == nil)
    }

    @Test func clickActionWaitsForTheSquishExceptUnderReduceMotion() {
        #expect(DuckInteraction.actionDelay(reduceMotion: false) == DuckInteraction.clickActionDelay)
        #expect(DuckInteraction.actionDelay(reduceMotion: true) == 0)
        #expect(DuckInteraction.clickActionDelay < DuckInteraction.squishDuration)
    }

    @Test func draggingRightTiltsCounterClockwiseAndCapsAtFourteen() {
        var i = DuckInteraction()
        for k in 0..<20 { i.dragMoved(dx: 30, now: at(Double(k) * 0.01)) }
        let f = i.frame(now: at(0.2), reduceMotion: false)
        #expect(f.rotation < 0 && f.rotation >= -DuckInteraction.maxTilt)
        #expect(i.busyUntil(now: at(0.2)) == .distantFuture)
        var left = DuckInteraction()
        for k in 0..<20 { left.dragMoved(dx: -30, now: at(Double(k) * 0.01)) }
        #expect(left.frame(now: at(0.2), reduceMotion: false).rotation > 0)
    }

    @Test func tiltLetsGoWhenTheDragPausesWhileStillHeld() {
        var i = DuckInteraction()
        for k in 0..<10 { i.dragMoved(dx: 20, now: at(Double(k) * 0.01)) }
        #expect(i.frame(now: at(0.1), reduceMotion: false).rotation < -1)
        #expect(i.frame(now: at(1), reduceMotion: false).rotation == 0)
    }

    @Test func releaseWobblesAcrossZeroAndSettles() {
        var i = DuckInteraction()
        for k in 0..<10 { i.dragMoved(dx: 30, now: at(Double(k) * 0.01)) }
        i.dragEnded(now: at(0.1))
        let start = i.frame(now: at(0.1), reduceMotion: false).rotation
        let swing = i.frame(now: at(0.1 + DuckInteraction.wobbleHalfPeriod), reduceMotion: false).rotation
        let back = i.frame(now: at(0.1 + 2 * DuckInteraction.wobbleHalfPeriod), reduceMotion: false).rotation
        #expect(start < 0 && swing > 0 && back < 0)
        #expect(abs(swing) < abs(start) && abs(back) < abs(swing))
        #expect(i.frame(now: at(0.1 + DuckInteraction.wobbleDuration), reduceMotion: false).rotation == 0)
        #expect(i.busyUntil(now: at(0.5)) == at(0.1 + DuckInteraction.wobbleDuration))
        #expect(i.busyUntil(now: at(5)) == nil)
    }

    @Test func releaseWithoutADragIsNothing() {
        var i = DuckInteraction()
        i.dragEnded(now: t0)
        #expect(i.frame(now: at(0.1), reduceMotion: false) == DuckFrame())
    }

    @Test func pickingTheDuckUpCancelsLeanAndSquish() {
        var i = DuckInteraction()
        i.hover(offsetX: 30, now: t0)
        i.clicked(now: at(1))
        i.dragMoved(dx: 0, now: at(1.05))
        #expect(i.frame(now: at(1.1), reduceMotion: false) == DuckFrame())
        i.hover(offsetX: 30, now: at(1.2))
        #expect(i.frame(now: at(2), reduceMotion: false) == DuckFrame())
    }

    @Test func reduceMotionDrawsNothingMoving() {
        var i = DuckInteraction()
        i.hover(offsetX: 30, now: t0)
        i.clicked(now: at(1))
        i.dragMoved(dx: 30, now: at(1.1))
        #expect(i.frame(now: at(1.15), reduceMotion: true) == DuckFrame())
        i.dragEnded(now: at(1.2))
        #expect(i.frame(now: at(1.3), reduceMotion: true) == DuckFrame())
    }

    @Test func interactionLayersOntoTheMoodMotion() {
        var base = DuckFrame(); base.offsetY = -4; base.rotation = 2; base.scaleX = 1.1
        var over = DuckFrame(); over.offsetX = 5; over.rotation = 9; over.scaleX = 1.2; over.scaleY = 0.8
        let f = base.adding(over)
        #expect(f.offsetY == -4 && f.offsetX == 5 && f.rotation == 11)
        #expect(abs(f.scaleX - 1.32) < 1e-9 && f.scaleY == 0.8)
    }

    @Test func finishedAlreadyFlapsSoNoSecondFlapExists() {
        // Slice 27.5 owns the happy flap: the finished mood plays `.flap` with the celebrating sprite for 45 s.
        var m = DuckMachine()
        m.update(mood: .finished, needsYouCount: 0, now: t0)
        let p = m.pose(now: at(1))
        #expect(p.motion == .flap && p.sprite == .finished)
    }
}
