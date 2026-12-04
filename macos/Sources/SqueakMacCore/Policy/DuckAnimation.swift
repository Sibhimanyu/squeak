import Foundation

/// The floating duck's behaviour as pure values (spec 27.5): which sprite, which motion, when it hops, how long it
/// celebrates. The mood is the daemon's word (`/state.deskGlance.mood`); nothing here decides it. The view only draws
/// what `DuckMachine.pose` and `DuckMotion.frame` say, so every rule is tested without a window.
public enum DuckMotion: String, Sendable, Equatable {
    /// Gentle bob; the view adds an occasional blink.
    case bob
    /// Paddle to the working glyph's beat, with ripples.
    case paddle
    /// Hops once now and then (see `DuckMachine.hopStartedAt`), still in between.
    case hop
    /// Finished: a flap and a hop, repeating for the celebration window.
    case flap
    /// Nothing moves.
    case still
}

/// The sprite files in `brand/mood-sprites/`; never redrawn.
public enum DuckMoodSprite: String, Sendable, Equatable, CaseIterable {
    case idle = "duck.png"
    case asleep = "duck-asleep.png"
    case working = "duck-working.png"
    case needsYou = "duck-needs_you.png"
    case offline = "duck-offline.png"
    case finished = "duck-celebrating.png"
}

public struct DuckPose: Sendable, Equatable {
    public var sprite: DuckMoodSprite
    public var motion: DuckMotion
    /// Offline reads dim and still.
    public var dimmed: Bool
    /// The count badge; only while something needs you.
    public var badge: Int?
    /// Awake sprites blink; asleep and offline do not.
    public var blinks: Bool
}

public struct DuckMachine: Sendable, Equatable {
    /// Needs you hops once on arrival, then again this often until it is seen.
    public static let hopInterval: TimeInterval = 30
    /// How long the happy flap lasts after a Duck finishes (the daemon's celebration window is the same 45 s).
    public static let finishedWindow: TimeInterval = 45
    /// How long one hop plays.
    public static let hopDuration: TimeInterval = 0.96

    public private(set) var mood: DeskMood = .asleep
    public private(set) var needsYouCount = 0
    /// When the current mood began.
    public private(set) var since: Date?
    /// When the latest hop began; the view plays `DuckMotion.frame(.hop ...)` from it.
    public private(set) var hopStartedAt: Date?
    private var seen = false

    public init() {}

    /// The mood to draw: the daemon's word, or offline when the daemon cannot be reached at all. A Mac that has not
    /// heard from the daemon yet reads asleep.
    public static func effectiveMood(_ glance: DeskGlanceState?, connected: Bool) -> DeskMood {
        if let glance, connected { return glance.mood }
        return connected ? .asleep : .offline
    }

    /// Feed the latest mood and needs-you count. A new mood restarts its clock; more things needing you than before
    /// (or a fresh arrival into needs you) is news again, so the hop returns.
    public mutating func update(mood newMood: DeskMood, needsYouCount count: Int, now: Date) {
        let wasNeeding = mood == .needsYou
        if newMood != mood || since == nil { since = now; hopStartedAt = nil }
        let grew = count > needsYouCount
        mood = newMood
        needsYouCount = max(0, count)
        if mood == .needsYou {
            if !wasNeeding || grew { seen = false; hopStartedAt = nil }
        } else {
            seen = false
        }
        _ = takeHop(now: now)
    }

    /// The person looked (opened the popout or clicked the duck): no more hops until something new needs them.
    public mutating func markSeen() { seen = true }

    /// Starts a hop when one is due and says so. Due: needs you, not seen, and none yet or the last one was
    /// `hopInterval` ago.
    @discardableResult
    public mutating func takeHop(now: Date) -> Bool {
        guard mood == .needsYou, !seen else { return false }
        if let last = hopStartedAt, now.timeIntervalSince(last) < Self.hopInterval { return false }
        hopStartedAt = now
        return true
    }

    /// When the view should next call `takeHop`: nil when no hop is pending.
    public func nextHop(now: Date) -> Date? {
        guard mood == .needsYou, !seen else { return nil }
        guard let last = hopStartedAt else { return now }
        return last.addingTimeInterval(Self.hopInterval)
    }

    /// True while the happy flap should still play.
    public func isCelebrating(now: Date) -> Bool {
        guard mood == .finished, let since else { return false }
        return now.timeIntervalSince(since) < Self.finishedWindow
    }

    public func pose(now: Date) -> DuckPose {
        switch mood {
        case .needsYou:
            return DuckPose(sprite: .needsYou, motion: .hop, dimmed: false, badge: needsYouCount > 0 ? needsYouCount : nil, blinks: false)
        case .finished:
            // Past the window a lingering "finished" settles to the calm awake duck.
            return isCelebrating(now: now)
                ? DuckPose(sprite: .finished, motion: .flap, dimmed: false, badge: nil, blinks: false)
                : DuckPose(sprite: .idle, motion: .bob, dimmed: false, badge: nil, blinks: true)
        case .working:
            return DuckPose(sprite: .working, motion: .paddle, dimmed: false, badge: nil, blinks: false)
        case .idle:
            return DuckPose(sprite: .idle, motion: .bob, dimmed: false, badge: nil, blinks: true)
        case .asleep:
            return DuckPose(sprite: .asleep, motion: .still, dimmed: false, badge: nil, blinks: false)
        case .offline:
            return DuckPose(sprite: .offline, motion: .still, dimmed: true, badge: nil, blinks: false)
        }
    }

    /// Reduce Motion: the same sprite, nothing moving; the view cross-fades between sprites.
    public func pose(now: Date, reduceMotion: Bool) -> DuckPose {
        var p = pose(now: now)
        if reduceMotion { p.motion = .still; p.blinks = false }
        return p
    }
}

/// One frame of the duck's transform; the keyframes are the approved mock's (docs/mocks/2026-12-01/desk-surfaces).
public struct DuckFrame: Sendable, Equatable {
    public var offsetX: Double = 0
    public var offsetY: Double = 0
    public var rotation: Double = 0
    public var scaleX: Double = 1
    public var scaleY: Double = 1
    /// 0 eyes open, 1 lid shut.
    public var blink: Double = 0
    /// Two ripples, each 0...1 through its life (empty when not paddling).
    public var ripples: [Double] = []

    public init() {}

    /// This frame with the person's interaction layered on: offsets and rotation add, scales multiply.
    public func adding(_ i: DuckFrame) -> DuckFrame {
        var f = self
        f.offsetX += i.offsetX
        f.offsetY += i.offsetY
        f.rotation += i.rotation
        f.scaleX *= i.scaleX
        f.scaleY *= i.scaleY
        return f
    }
}

extension DuckMotion {
    /// The frame at `t` seconds. `glyphTime` is the working glyph's own clock (`TideMotion.clock`), so the paddle keeps
    /// its beat. `sinceHop` is seconds since the latest hop began (nil when none).
    public static func frame(_ motion: DuckMotion, t: Double, glyphTime: Double, sinceHop: Double?, blinks: Bool) -> DuckFrame {
        var f = DuckFrame()
        if blinks { f.blink = blink(at: t) }
        switch motion {
        case .still:
            break
        case .bob:
            // 3.4 s alternate, 0 to -4 pt.
            f.offsetY = -4 * ease(alternate(t, period: 3.4))
        case .paddle:
            // 1.1 s alternate: rotate -2.5 to 2.5 deg, rise 0 to -3 pt; ripples every half beat.
            let a = ease(alternate(glyphTime, period: 1.1))
            f.rotation = -2.5 + 5 * a
            f.offsetY = -3 * a
            f.ripples = [phase(glyphTime, period: 1.1), phase(glyphTime + 0.55, period: 1.1)]
        case .hop:
            if let h = sinceHop { hop(h, into: &f) }
        case .flap:
            // 2.8 s loop: two flaps in the first third, calm for the rest.
            let c = t.truncatingRemainder(dividingBy: 2.8) / 2.8
            switch c {
            case 0..<0.08: lerp(&f, y: -18, r: -4, c / 0.08)
            case 0.08..<0.16: lerp(&f, y: -18, r: -4, 1 - (c - 0.08) / 0.08)
            case 0.16..<0.24: lerp(&f, y: -14, r: 4, (c - 0.16) / 0.08)
            case 0.24..<0.32: lerp(&f, y: -14, r: 4, 1 - (c - 0.24) / 0.08)
            default: break
            }
        }
        return f
    }

    private static func lerp(_ f: inout DuckFrame, y: Double, r: Double, _ k: Double) {
        let e = ease(min(1, max(0, k)))
        f.offsetY = y * e
        f.rotation = r * e
    }

    /// One hop (0.96 s): up 22 pt and stretched, land squashed, a small rebound, settle.
    private static func hop(_ h: Double, into f: inout DuckFrame) {
        let d = DuckMachine.hopDuration
        guard h >= 0, h < d else { return }
        let c = h / d
        func mix(_ a: Double, _ b: Double, _ k: Double) -> Double { a + (b - a) * ease(k) }
        switch c {
        case 0..<0.25:
            let k = c / 0.25
            f.offsetY = mix(0, -22, k); f.scaleX = mix(1, 0.97, k); f.scaleY = mix(1, 1.04, k)
        case 0.25..<0.5625:
            let k = (c - 0.25) / 0.3125
            f.offsetY = mix(-22, 0, k); f.scaleX = mix(0.97, 1.08, k); f.scaleY = mix(1.04, 0.9, k)
        case 0.5625..<0.75:
            let k = (c - 0.5625) / 0.1875
            f.offsetY = mix(0, -7, k); f.scaleX = mix(1.08, 1, k); f.scaleY = mix(0.9, 1, k)
        default:
            let k = (c - 0.75) / 0.25
            f.offsetY = mix(-7, 0, k)
        }
    }

    /// A blink every 4.6 s: shut over 94 to 96 percent of the cycle.
    static func blink(at t: Double) -> Double {
        let c = t.truncatingRemainder(dividingBy: 4.6) / 4.6
        guard c >= 0.94, c < 0.96 else { return 0 }
        return 1 - abs((c - 0.95) / 0.01)
    }

    /// 0...1...0 over `period` seconds' alternation (CSS `alternate`: forward then back).
    static func alternate(_ t: Double, period: Double) -> Double {
        var x = t.truncatingRemainder(dividingBy: period * 2) / period
        if x < 0 { x += 2 }
        return x <= 1 ? x : 2 - x
    }

    static func phase(_ t: Double, period: Double) -> Double {
        let c = t.truncatingRemainder(dividingBy: period) / period
        return c < 0 ? c + 1 : c
    }

    /// ease-in-out, as the mock's `ease-in-out`.
    static func ease(_ x: Double) -> Double { x * x * (3 - 2 * x) }
}
