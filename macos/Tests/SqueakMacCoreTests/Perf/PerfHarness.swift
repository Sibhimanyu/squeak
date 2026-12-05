import Foundation
import Testing

/// The headless perf harness (Phase B2): runs one piece of pure Core work N times, takes the median with `ContinuousClock`,
/// prints `perf <name> median=<ms> budget=<ms>` and fails when the median is over budget.
///
/// Budgets are about 3x the median measured on the owner's Mac (see `.context/arch/perf-baseline.md`), one for a debug build
/// and one for a release build, so a real regression (an O(n^2) step, a decode that crept in) fails and noise does not.
/// `SQUEAK_PERF_BUDGET_SCALE=2` doubles every budget on a slower machine; `SQUEAK_PERF_RECORD=1` never fails (to re-measure).
enum Perf {
    struct Budget {
        var debug: Double
        var release: Double
        var ms: Double {
            #if DEBUG
            debug
            #else
            release
            #endif
        }
    }

    static var scale: Double { ProcessInfo.processInfo.environment["SQUEAK_PERF_BUDGET_SCALE"].flatMap(Double.init) ?? 1 }
    static var recording: Bool { ProcessInfo.processInfo.environment["SQUEAK_PERF_RECORD"] != nil }

    static func milliseconds(_ d: Duration) -> Double {
        Double(d.components.seconds) * 1000 + Double(d.components.attoseconds) / 1e15
    }

    static func median(_ xs: [Double]) -> Double {
        let s = xs.sorted()
        return s.isEmpty ? 0 : (s.count % 2 == 1 ? s[s.count / 2] : (s[s.count / 2 - 1] + s[s.count / 2]) / 2)
    }

    /// `setup` runs untimed before each run (fresh state); `work` is what is timed. One warm-up run is dropped.
    @discardableResult
    static func measure<S>(
        _ name: String, runs: Int = 9, budget: Budget, sourceLocation: SourceLocation = #_sourceLocation,
        setup: () -> S, work: (S) -> Void
    ) -> Double {
        let clock = ContinuousClock()
        var samples: [Double] = []
        for i in 0...runs {
            let state = setup()
            let d = clock.measure { work(state) }
            if i > 0 { samples.append(milliseconds(d)) }
        }
        let med = median(samples)
        let limit = budget.ms * scale
        print(String(format: "perf %@ median=%.2f budget=%.2f", name, med, limit))
        if !recording { #expect(med <= limit, "perf \(name) median \(med) ms is over its budget \(limit) ms", sourceLocation: sourceLocation) }
        return med
    }

    @discardableResult
    static func measure(_ name: String, runs: Int = 9, budget: Budget, sourceLocation: SourceLocation = #_sourceLocation, work: () -> Void) -> Double {
        measure(name, runs: runs, budget: budget, sourceLocation: sourceLocation, setup: { () }, work: { _ in work() })
    }
}
