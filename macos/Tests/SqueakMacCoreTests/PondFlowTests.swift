import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Pond flow: swipe, back and click targets")
struct PondFlowTests {
    // MARK: Swipe

    /// Feeds a gesture of `steps` events of (dx, dy) each, with began first and ended last; returns every decision.
    private func gesture(_ swipe: inout PondSwipe, dx: Double, dy: Double = 0, steps: Int, current: PondPage, momentum: Int = 0) -> [PondPage] {
        var out: [PondPage] = []
        for i in 0..<steps {
            if let p = swipe.feed(dx: dx, dy: dy, phase: i == 0 ? .began : .changed, momentum: false, current: current) { out.append(p) }
        }
        if let p = swipe.feed(dx: 0, dy: 0, phase: .ended, momentum: false, current: current) { out.append(p) }
        for _ in 0..<momentum { if let p = swipe.feed(dx: dx, dy: dy, phase: .none, momentum: true, current: current) { out.append(p) } }
        return out
    }

    @Test func fingersLeftShowTheRoomAndRightShowTheDashboard() {
        var s = PondSwipe()
        #expect(gesture(&s, dx: -20, steps: 6, current: .dashboard) == [.room])
        #expect(gesture(&s, dx: 20, steps: 6, current: .room) == [.dashboard])
    }

    @Test func oneSwitchPerGestureEvenWithMomentum() {
        var s = PondSwipe()
        #expect(gesture(&s, dx: -30, steps: 20, current: .dashboard, momentum: 30) == [.room])
    }

    @Test func momentumAloneNeverSwitches() {
        var s = PondSwipe()
        for _ in 0..<40 { #expect(s.feed(dx: -50, dy: 0, phase: .none, momentum: true, current: .dashboard) == nil) }
        // A mouse wheel has no phase.
        #expect(s.feed(dx: -500, dy: 0, phase: .none, momentum: false, current: .dashboard) == nil)
    }

    @Test func belowTheThresholdNothingHappensAndTheNextGestureStartsFresh() {
        var s = PondSwipe()
        #expect(gesture(&s, dx: -5, steps: 5, current: .dashboard).isEmpty)
        #expect(gesture(&s, dx: -5, steps: 5, current: .dashboard).isEmpty)
        #expect(gesture(&s, dx: -20, steps: 5, current: .dashboard) == [.room])
    }

    @Test func aVerticalScrollIsNotASwipe() {
        var s = PondSwipe()
        #expect(gesture(&s, dx: -4, dy: 30, steps: 20, current: .dashboard).isEmpty)
        // Even if it drifts sideways later in the same gesture.
        var t = PondSwipe()
        _ = t.feed(dx: 0, dy: 60, phase: .began, momentum: false, current: .dashboard)
        #expect(t.feed(dx: -300, dy: 0, phase: .changed, momentum: false, current: .dashboard) == nil)
    }

    @Test func aSwipeTowardsThePageAlreadyShownDoesNothingButUsesUpTheGesture() {
        var s = PondSwipe()
        #expect(gesture(&s, dx: -30, steps: 6, current: .room).isEmpty)
    }

    // MARK: Click targets

    private func message(_ author: RoomMessageAuthor, goesTo: String? = nil, parts: [RoomPart] = [.text("hi", .normal)]) -> RoomMessage {
        var m = RoomMessage(id: "m", at: 0, author: author, parts: parts)
        m.goesTo = goesTo
        return m
    }
    private let duck = RoomMessageAuthor(kind: .duck, key: "d:s1", name: "Marlow", sessionId: "s1")

    // MARK: Inspector stash

    private func visible(_ l: DockLayout, enabled: Bool? = nil) -> Bool {
        InspectorStash.rightVisible(l, files: DockFiles(), terminals: DockTerminals(), enabled: enabled)
    }

}

@Suite("Pond drag: following the fingers, committing, the hint")
struct PondDragTests {
    /// Steps are (dx, dy, seconds since the last event); the gesture starts at t = 1.
    private func run(_ steps: [(Double, Double, Double)], current: PondPage = .dashboard, width: Double = 1000, end: Bool = true, rest: Double = 0) -> [PondDrag.Update] {
        var d = PondDrag(); var out: [PondDrag.Update] = []; var t = 1.0
        out += d.feed(dx: 0, dy: 0, phase: .began, momentum: false, current: current, width: width, time: t).map { [$0] } ?? []
        for s in steps {
            t += s.2
            out += d.feed(dx: s.0, dy: s.1, phase: .changed, momentum: false, current: current, width: width, time: t).map { [$0] } ?? []
        }
        if end { out += d.feed(dx: 0, dy: 0, phase: .ended, momentum: false, current: current, width: width, time: t + rest).map { [$0] } ?? [] }
        return out
    }

    @Test func slowDragPastThirtyPercentCommitsOnEndNotBefore() {
        // 4 x 80 pt, 0.2 s apart: no flick, 32% of 1000.
        let out = run([(-80, 0, 0.2), (-80, 0, 0.2), (-80, 0, 0.2), (-80, 0, 0.2)], rest: 0.3)
        #expect(out.last == .commit(.room, from: 0.32, velocity: 0))
        #expect(!out.dropLast().contains { if case .commit = $0 { true } else { false } })
        #expect(out.first == .track(0.08))
    }

    @Test func aFlickCommitsEvenWhenShort() {
        // 90 pt in 60 ms = 1500 pt/s, only 9% of the width.
        let out = run([(-30, 0, 0.02), (-30, 0, 0.02), (-30, 0, 0.02)])
        guard case .commit(let page, let from, let v)? = out.last else { Issue.record("no commit"); return }
        #expect(page == .room && abs(from - 0.09) < 1e-9 && v > 1000)
    }

    @Test func aGestureThatStartsVerticalIsNeverTracked() {
        let out = run([(-2, 8, 0.02), (-60, 40, 0.02), (-300, 10, 0.02)], rest: 0.3)
        #expect(out.isEmpty)
    }

}

@Suite("Swipe feel: velocity, commit, finish, ring, haptic, hint")
struct SwipeFeelTests {

}

@Suite struct SwipeGestureGateTests {

    // MARK: Axis lock

    private func feedAll(_ d: inout PondDrag, _ steps: [(Double, Double, PondSwipe.Phase, Bool)]) -> [PondDrag.Update] {
        var out: [PondDrag.Update] = []; var t = 1.0
        for (dx, dy, ph, mom) in steps {
            t += 0.008
            if let u = d.feed(dx: dx, dy: dy, phase: ph, momentum: mom, current: .dashboard, width: 1000, time: t) { out.append(u) }
        }
        return out
    }

}
