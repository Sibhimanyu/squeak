import Foundation
@testable import SqueakMacCore

/// A clock only the test moves. `sleep` suspends until `advance` carries the time past its deadline (a sleeper whose time
/// has come resumes once per advance, however far it jumped), so a ticker or a watchdog runs exactly when the test says,
/// with no real waiting.
final class ManualClock: BrokerClock, @unchecked Sendable {
    private struct Sleeper { var deadline: Date; var resume: CheckedContinuation<Void, Error> }
    private let lock = NSLock()
    private var current: Date
    private var sleepers: [UUID: Sleeper] = [:]

    init(start: Date = Date(timeIntervalSince1970: 1_800_000_000)) { current = start }

    func now() -> Date { lock.withLock { current } }

    /// How many tasks are sleeping on this clock right now.
    var sleeping: Int { lock.withLock { sleepers.count } }

    func advance(_ seconds: TimeInterval) {
        let due = lock.withLock { () -> [CheckedContinuation<Void, Error>] in
            current = current.addingTimeInterval(seconds)
            let ready = sleepers.filter { $0.value.deadline <= current }
            for id in ready.keys { sleepers[id] = nil }
            return ready.values.map(\.resume)
        }
        for c in due { c.resume() }
    }

    func sleep(for duration: Duration) async throws {
        let id = UUID()
        let seconds = Double(duration.components.seconds) + Double(duration.components.attoseconds) / 1e18
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (c: CheckedContinuation<Void, Error>) in
                let cancelled = lock.withLock { () -> Bool in
                    if Task.isCancelled { return true }
                    sleepers[id] = Sleeper(deadline: current.addingTimeInterval(seconds), resume: c)
                    return false
                }
                if cancelled { c.resume(throwing: CancellationError()) }
            }
        } onCancel: {
            let c = lock.withLock { () -> CheckedContinuation<Void, Error>? in
                defer { sleepers[id] = nil }
                return sleepers[id]?.resume
            }
            c?.resume(throwing: CancellationError())
        }
    }
}
