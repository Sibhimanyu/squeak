import Foundation

/// The floating duck's reactions to the pointer (spec 27.6) as pure values: hover lean, click squish, drag tilt and the
/// wobble on release. The happy flap is not here: a finished Duck is the `.finished` mood's `DuckMotion.flap`
/// (DuckAnimation.swift). Keyframes are the approved mock's (docs/mocks/2026-12-01/desk-surfaces, "Floating duck:
/// states": Hover, Click, Drag). The view only feeds events in and applies the `DuckFrame` that comes out.
/// Reduce Motion: no lean, squish, tilt or wobble; the click action runs at once.
public struct DuckInteraction: Sendable, Equatable {
    /// Lean at full: rotate 9 degrees and shift 5 pt toward the pointer.
    public static let maxLean = (rotation: 9.0, offsetX: 5.0)
    /// The pointer this far (pt) from the duck's centre leans it fully.
    public static let leanReach = 30.0
    /// The lean eases in and out over the standard motion token.
    public static let leanDuration = MotionToken.standard.duration
    /// Squish: 0.528 s, wide and flat, then tall, then rest (mock `sq`, 66 / 74 / 82 percent of 2.4 s).
    public static let squishDuration = 0.528
    /// The click action runs this long after the press lands, as the squish reaches its widest.
    public static let clickActionDelay = 0.144
    /// Tilt while dragged, at most this many degrees (mock `drag`: -14).
    public static let maxTilt = 14.0
    /// The tilt lets go this long after the last drag event, over `tiltRelease`.
    static let tiltHold = 0.08
    static let tiltRelease = 0.2
    /// Release wobble: -14, +8, -4, rest, a swing every 0.36 s; amplitude decays with time constant 0.6 s.
    public static let wobbleHalfPeriod = 0.36
    public static let wobbleDuration = 2.0
    static let wobbleDecay = 0.6

    // Hover lean: eased from `leanFrom` to `leanTarget` (-1...1) since `leanChangedAt`.
    private var leanFrom = 0.0
    private var leanTarget = 0.0
    private var leanChangedAt: Date?
    // Click.
    private var squishAt: Date?
    // Drag.
    private var dragging = false
    private var tilt = 0.0
    private var lastDragAt: Date?
    private var wobbleAt: Date?
    private var wobbleFrom = 0.0
    /// Bumped on every event so the view can re-evaluate when to run its timeline.
    public private(set) var revision = 0

    public init() {}

    // MARK: Events

    /// The pointer is over the duck at `x` points from its centre (negative left). Dragging owns the duck: ignored.
    public mutating func hover(offsetX x: Double, now: Date) {
        guard !dragging else { return }
        let target = max(-1, min(1, x / Self.leanReach))
        // Re-aim only on a real change so a trembling pointer does not restart the ease every event.
        guard abs(target - leanTarget) > 0.05 else { return }
        retarget(to: target, now: now)
    }

    /// The pointer left the duck: ease back upright.
    public mutating func hoverEnded(now: Date) {
        guard leanTarget != 0 else { return }
        retarget(to: 0, now: now)
    }

    /// A click landed: squish.
    public mutating func clicked(now: Date) {
        squishAt = now
        revision += 1
    }

    /// The window moved `dx` points since the last event (screen x, right positive). The duck tilts against the motion.
    public mutating func dragMoved(dx: Double, now: Date) {
        if !dragging {
            // Picking it up cancels a lean and any wobble still running.
            dragging = true
            leanFrom = 0; leanTarget = 0; leanChangedAt = nil
            wobbleAt = nil
            squishAt = nil
        }
        let target = -max(-Self.maxTilt, min(Self.maxTilt, dx * 3))
        tilt = tilt * 0.6 + target * 0.4
        lastDragAt = now
        revision += 1
    }

    /// Let go: the tilt swings out and settles.
    public mutating func dragEnded(now: Date) {
        guard dragging else { return }
        wobbleFrom = currentTilt(now: now)
        wobbleAt = now
        dragging = false
        tilt = 0
        lastDragAt = nil
        revision += 1
    }

    // MARK: Frames

    /// The interaction's share of the transform at `now`; identity under Reduce Motion.
    public func frame(now: Date, reduceMotion: Bool) -> DuckFrame {
        var f = DuckFrame()
        guard !reduceMotion else { return f }
        let lean = currentLean(now: now)
        f.rotation = Self.maxLean.rotation * lean
        f.offsetX = Self.maxLean.offsetX * lean
        if let at = squishAt { Self.squish(now.timeIntervalSince(at), into: &f) }
        f.rotation += dragging ? currentTilt(now: now) : wobble(now: now)
        return f
    }

    /// When the timeline can stop: nil when nothing is moving now, `.distantFuture` while a drag is in hand.
    public func busyUntil(now: Date) -> Date? {
        if dragging { return .distantFuture }
        var end: Date?
        func extend(_ d: Date) { if end == nil || d > end! { end = d } }
        if let c = leanChangedAt, now.timeIntervalSince(c) < Self.leanDuration { extend(c.addingTimeInterval(Self.leanDuration)) }
        if let s = squishAt, now.timeIntervalSince(s) < Self.squishDuration { extend(s.addingTimeInterval(Self.squishDuration)) }
        if let w = wobbleAt, now.timeIntervalSince(w) < Self.wobbleDuration { extend(w.addingTimeInterval(Self.wobbleDuration)) }
        return end
    }

    /// How long the click action waits for the squish; none under Reduce Motion.
    public static func actionDelay(reduceMotion: Bool) -> TimeInterval { reduceMotion ? 0 : clickActionDelay }

    // MARK: Internals

    private mutating func retarget(to target: Double, now: Date) {
        leanFrom = currentLean(now: now)
        leanTarget = target
        leanChangedAt = now
        revision += 1
    }

    private func currentLean(now: Date) -> Double {
        guard let c = leanChangedAt else { return leanTarget }
        let k = min(1, max(0, now.timeIntervalSince(c) / Self.leanDuration))
        return leanFrom + (leanTarget - leanFrom) * DuckMotion.ease(k)
    }

    private func currentTilt(now: Date) -> Double {
        guard let last = lastDragAt else { return tilt }
        let k = (now.timeIntervalSince(last) - Self.tiltHold) / Self.tiltRelease
        return tilt * (1 - min(1, max(0, k)))
    }

    private func wobble(now: Date) -> Double {
        guard let w = wobbleAt else { return 0 }
        let t = now.timeIntervalSince(w)
        guard t >= 0, t < Self.wobbleDuration else { return 0 }
        // Fade the last stretch so the cut-off at `wobbleDuration` is not a jump.
        let fade = min(1, (Self.wobbleDuration - t) / 0.3)
        return wobbleFrom * exp(-t / Self.wobbleDecay) * cos(Double.pi * t / Self.wobbleHalfPeriod) * fade
    }

    private static func squish(_ t: Double, into f: inout DuckFrame) {
        guard t >= 0, t < squishDuration else { return }
        func mix(_ a: Double, _ b: Double, _ k: Double) -> Double { a + (b - a) * DuckMotion.ease(k) }
        switch t {
        case ..<0.144:
            let k = t / 0.144
            f.scaleX = mix(1, 1.14, k); f.scaleY = mix(1, 0.82, k)
        case ..<0.336:
            let k = (t - 0.144) / 0.192
            f.scaleX = mix(1.14, 0.96, k); f.scaleY = mix(0.82, 1.07, k)
        default:
            let k = (t - 0.336) / 0.192
            f.scaleX = mix(0.96, 1, k); f.scaleY = mix(1.07, 1, k)
        }
    }
}
