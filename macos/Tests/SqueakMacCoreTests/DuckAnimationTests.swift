import Foundation
import Testing
@testable import SqueakMacCore

// Slice 27.5 (spec 27): the floating duck's state machine. The mood is the daemon's; this only maps it to a sprite and a
// motion and keeps the hop schedule and the celebration window.

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }

@Suite struct DuckAnimationTests {
    @Test func everyMoodHasItsSprite() {
        let table: [(DeskMood, DuckMoodSprite, DuckMotion)] = [
            (.asleep, .asleep, .still), (.idle, .idle, .bob), (.working, .working, .paddle),
            (.needsYou, .needsYou, .hop), (.offline, .offline, .still), (.finished, .finished, .flap),
        ]
        for (mood, sprite, motion) in table {
            var m = DuckMachine()
            m.update(mood: mood, needsYouCount: mood == .needsYou ? 1 : 0, now: t0)
            let p = m.pose(now: t0)
            #expect(p.sprite == sprite, "\(mood)")
            #expect(p.motion == motion, "\(mood)")
        }
    }

    @Test func idleBlinksAndAsleepDoesNot() {
        var m = DuckMachine()
        m.update(mood: .idle, needsYouCount: 0, now: t0)
        #expect(m.pose(now: t0).blinks)
        m.update(mood: .asleep, needsYouCount: 0, now: t0)
        #expect(!m.pose(now: t0).blinks)
    }

    @Test func offlineIsDimAndStill() {
        var m = DuckMachine()
        m.update(mood: .offline, needsYouCount: 0, now: t0)
        let p = m.pose(now: t0)
        #expect(p.dimmed && p.motion == .still && p.badge == nil)
    }

    @Test func needsYouShowsTheCountBadgeOnlyWhileNeeded() {
        var m = DuckMachine()
        m.update(mood: .needsYou, needsYouCount: 2, now: t0)
        #expect(m.pose(now: t0).badge == 2)
        m.update(mood: .working, needsYouCount: 0, now: at(1))
        #expect(m.pose(now: at(1)).badge == nil)
    }

    @Test func needsYouHopsOnceThenEvery30SecondsUntilSeen() {
        var m = DuckMachine()
        m.update(mood: .needsYou, needsYouCount: 1, now: t0)
        #expect(m.hopStartedAt == t0)
        var hop = m.takeHop(now: at(29.9))
        #expect(!hop)
        #expect(m.nextHop(now: at(10)) == at(30))
        hop = m.takeHop(now: at(30))
        #expect(hop)
        #expect(m.hopStartedAt == at(30))
        hop = m.takeHop(now: at(60))
        #expect(hop)
        m.markSeen()
        hop = m.takeHop(now: at(90))
        #expect(!hop)
        #expect(m.nextHop(now: at(90)) == nil)
    }

    @Test func aNewThingNeedingYouAfterSeenHopsAgain() {
        var m = DuckMachine()
        m.update(mood: .needsYou, needsYouCount: 1, now: t0)
        m.markSeen()
        m.update(mood: .needsYou, needsYouCount: 1, now: at(5))
        #expect(m.nextHop(now: at(5)) == nil)
        m.update(mood: .needsYou, needsYouCount: 2, now: at(10))
        #expect(m.hopStartedAt == at(10))
    }

    @Test func leavingAndReturningToNeedsYouHopsAgain() {
        var m = DuckMachine()
        m.update(mood: .needsYou, needsYouCount: 1, now: t0)
        m.markSeen()
        m.update(mood: .working, needsYouCount: 0, now: at(5))
        m.update(mood: .needsYou, needsYouCount: 1, now: at(8))
        #expect(m.hopStartedAt == at(8))
    }

    @Test func noHopsOutsideNeedsYou() {
        var m = DuckMachine()
        for mood in [DeskMood.asleep, .idle, .working, .offline, .finished] {
            m.update(mood: mood, needsYouCount: 0, now: t0)
            let hop = m.takeHop(now: at(100))
            #expect(!hop, "\(mood)")
            #expect(m.nextHop(now: at(100)) == nil)
        }
    }

    @Test func finishedFlapsFor45SecondsThenSettlesCalm() {
        var m = DuckMachine()
        m.update(mood: .finished, needsYouCount: 0, now: t0)
        #expect(m.isCelebrating(now: at(44)))
        #expect(m.pose(now: at(44)).motion == .flap)
        #expect(!m.isCelebrating(now: at(45)))
        #expect(m.pose(now: at(46)).sprite == .idle)
    }

    @Test func reduceMotionKeepsTheSpriteAndStopsEverythingMoving() {
        var m = DuckMachine()
        m.update(mood: .working, needsYouCount: 0, now: t0)
        let p = m.pose(now: t0, reduceMotion: true)
        #expect(p.sprite == .working && p.motion == .still && !p.blinks)
        m.update(mood: .needsYou, needsYouCount: 3, now: at(1))
        #expect(m.pose(now: at(1), reduceMotion: true).badge == 3)
    }

    @Test func theMoodIsTheDaemonsWordAndAnUnreachableDaemonReadsOffline() {
        #expect(DuckMachine.effectiveMood(DeskGlanceState(mood: .idle), connected: true) == .idle)
        #expect(DuckMachine.effectiveMood(DeskGlanceState(mood: .working), connected: false) == .offline)
        #expect(DuckMachine.effectiveMood(nil, connected: false) == .offline)
        #expect(DuckMachine.effectiveMood(nil, connected: true) == .asleep)
    }

    @Test func motionFramesFollowTheMock() {
        // Idle bob is at rest at 0 and 4 pt up at the end of its 3.4 s half-cycle.
        #expect(DuckMotion.frame(.bob, t: 0, glyphTime: 0, sinceHop: nil, blinks: false).offsetY == 0)
        #expect(abs(DuckMotion.frame(.bob, t: 3.4, glyphTime: 0, sinceHop: nil, blinks: false).offsetY + 4) < 1e-9)
        // The hop peaks 22 pt up a quarter in and is done after 0.96 s.
        let peak = DuckMotion.frame(.hop, t: 0, glyphTime: 0, sinceHop: 0.24, blinks: false)
        #expect(abs(peak.offsetY + 22) < 1e-9)
        #expect(DuckMotion.frame(.hop, t: 0, glyphTime: 0, sinceHop: 1.5, blinks: false) == DuckFrame())
        #expect(DuckMotion.frame(.hop, t: 0, glyphTime: 0, sinceHop: nil, blinks: false) == DuckFrame())
        // The paddle takes the glyph's clock, with two ripples half a beat apart.
        let paddle = DuckMotion.frame(.paddle, t: 99, glyphTime: 1.1, sinceHop: nil, blinks: false)
        #expect(abs(paddle.rotation - 2.5) < 1e-9)
        #expect(paddle.ripples.count == 2)
        // A blink shuts the lid mid-cycle and only when asked to.
        #expect(DuckMotion.frame(.bob, t: 4.6 * 0.95, glyphTime: 0, sinceHop: nil, blinks: true).blink > 0.9)
        #expect(DuckMotion.frame(.bob, t: 4.6 * 0.95, glyphTime: 0, sinceHop: nil, blinks: false).blink == 0)
        // Still never moves.
        #expect(DuckMotion.frame(.still, t: 5, glyphTime: 5, sinceHop: 0.2, blinks: false) == DuckFrame())
    }
}
