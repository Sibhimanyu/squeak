import Foundation
import Observation

/// The agent's message as it is being written, in an observable of its own that only the streaming leaf view reads, so
/// a token never invalidates the detail view around it. Text reaches it at most ~15 times a second (`PublishGate`); a
/// push that is held back is published by a trailing flush, so the last words always arrive.
@MainActor @Observable
public final class StreamingTextBuffer {
    public private(set) var text = ""
    @ObservationIgnored private var latest = ""
    @ObservationIgnored private var gate = PublishGate()
    @ObservationIgnored private var trailing: Task<Void, Never>?

    public init() {}

    public func push(_ full: String, force: Bool = false) {
        latest = full
        let now = Date()
        if gate.admit(now: now, force: force || full.isEmpty) {
            trailing?.cancel(); trailing = nil
            if text != full { text = full }
        } else if trailing == nil {
            let delay = gate.wait(now: now)
            trailing = Task { [weak self] in
                try? await Task.sleep(for: .seconds(delay))
                guard !Task.isCancelled, let self else { return }
                trailing = nil
                _ = gate.admit(now: Date(), force: true)
                if text != latest { text = latest }
            }
        }
    }

    public func clear() { trailing?.cancel(); trailing = nil; latest = ""; if !text.isEmpty { text = "" } }
}
