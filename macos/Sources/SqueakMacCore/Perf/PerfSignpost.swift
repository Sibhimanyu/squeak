import Foundation
import os

/// The felt-latency intervals (Phase B2 "measure first"): click -> painted, not just the synchronous work `Signposts` times.
/// Each is an `OSSignposter` interval on subsystem `com.squeak.mac`, category `perf`, and ends with one `.notice` line,
/// `perf <name> <ms> ms`, so `log show --predicate 'category == "perf"'` gives the timings with no Instruments.
///
/// One interval per name is in flight at a time (a new `begin` replaces an unfinished one: the click that matters is the last),
/// and `end` with nothing in flight does nothing, so a paint hook may call it on every appearance. Callable from any thread.
public enum PerfSignpost {
    public static let subsystem = Signposts.subsystem
    public static let category = "perf"

    public enum Interval: String, CaseIterable, Sendable {
        /// A Duck click -> the zoom settled -> the chat's first timeline row drawn.
        case duckOpen = "duck.open"
        /// The Room page appearing -> its feed's rows drawn.
        case roomFirstPaint = "room.firstPaint"
        /// One scroll gesture in the Room, first movement to a pause.
        case roomScroll = "room.scroll"
        /// A Pond chosen (sidebar, link) -> its page mounted.
        case pondSwitch = "pond.switch"
        /// The Dashboard chosen -> its page drawn.
        case dashboardOpen = "dashboard.open"
        /// A chat shown -> its first timeline row drawn.
        case chatFirstPaint = "chat.firstPaint"
        /// A Stage open request -> the work's first frame drawn.
        case stageOpen = "stage.open"

        var name: StaticString {
            switch self {
            case .duckOpen: "duck.open"
            case .roomFirstPaint: "room.firstPaint"
            case .roomScroll: "room.scroll"
            case .pondSwitch: "pond.switch"
            case .dashboardOpen: "dashboard.open"
            case .chatFirstPaint: "chat.firstPaint"
            case .stageOpen: "stage.open"
            }
        }
    }

    private struct Running { var state: OSSignpostIntervalState; var start: ContinuousClock.Instant }

    private static let signposter = OSSignposter(subsystem: subsystem, category: category)
    private static let logger = Logger(subsystem: subsystem, category: category)
    private static let running = OSAllocatedUnfairLock(initialState: [Interval: Running]())
    private static let pulses = OSAllocatedUnfairLock(initialState: [Interval: ContinuousClock.Instant]())

    /// Starts `interval`; an unfinished one of the same name is dropped.
    public static func begin(_ interval: Interval) {
        let state = signposter.beginInterval(interval.name, id: signposter.makeSignpostID())
        let old = running.withLock { table -> Running? in
            let old = table[interval]
            table[interval] = Running(state: state, start: .now)
            return old
        }
        if let old { signposter.endInterval(interval.name, old.state, "abandoned") }
    }

    /// Ends `interval` and logs its milliseconds; nothing when it is not in flight. Returns the milliseconds (for tests).
    @discardableResult
    public static func end(_ interval: Interval) -> Double? { end(interval, trimming: .zero) }

    @discardableResult
    private static func end(_ interval: Interval, trimming: Duration) -> Double? {
        guard let run = running.withLock({ $0.removeValue(forKey: interval) }) else { return nil }
        let ms = max(0, milliseconds(run.start.duration(to: .now) - trimming))
        signposter.endInterval(interval.name, run.state)
        logger.notice("perf \(interval.rawValue, privacy: .public) \(ms, format: .fixed(precision: 1), privacy: .public) ms")
        return ms
    }

    /// A step inside a running interval (`duck.open` zoom settled): an event on the signposter and a line with the time so far.
    public static func lap(_ interval: Interval, _ label: StaticString) {
        guard let start = running.withLock({ $0[interval]?.start }) else { return }
        let ms = milliseconds(start.duration(to: .now))
        signposter.emitEvent(interval.name, id: signposter.makeSignpostID(), "\(label)")
        logger.notice("perf \(interval.rawValue, privacy: .public) \(label, privacy: .public) \(ms, format: .fixed(precision: 1), privacy: .public) ms")
    }

    /// For a burst of events (scroll): the first call begins `interval`; the interval ends once `idle` passes with no further call,
    /// and is logged as the burst up to its last event (the idle wait is taken off). One monitor task per burst, not per event.
    public static func pulse(_ interval: Interval, idle: Duration = .milliseconds(250)) {
        let now = ContinuousClock.now
        let first = pulses.withLock { table -> Bool in
            let first = table[interval] == nil
            table[interval] = now
            return first
        }
        guard first else { return }
        begin(interval)
        Task.detached {
            while true {
                try? await Task.sleep(for: idle)
                let last = pulses.withLock { $0[interval] } ?? .now
                if last.duration(to: .now) >= idle {
                    pulses.withLock { _ = $0.removeValue(forKey: interval) }
                    end(interval, trimming: idle)
                    return
                }
            }
        }
    }

    public static func isRunning(_ interval: Interval) -> Bool { running.withLock { $0[interval] != nil } }

    static func milliseconds(_ d: Duration) -> Double {
        Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
    }
}
