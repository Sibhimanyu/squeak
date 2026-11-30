import Foundation

/// What the read-only steps popover for one Duckling says: its title and model, and the state of its one Stop button
/// (idle, then stopping, then stopped or failed with the host's own sentence). Pure, so the view only draws it.
public struct DucklingStepsPresentation: Equatable, Sendable {
    public enum StopState: Equatable, Sendable {
        case idle, stopping, stopped
        case failed(String)
    }

    /// What the Stop button draws.
    public struct StopButton: Equatable, Sendable {
        public var label: String
        public var isEnabled: Bool
        /// The route's refusal sentence, under the button.
        public var failure: String?
    }

    public var title: String
    public var model: String?
    public var state: StopState = .idle

    public init(_ d: Duckling) {
        let t = d.title.trimmingCharacters(in: .whitespacesAndNewlines)
        title = t.isEmpty ? "Helper" : t
        let m = d.model?.trimmingCharacters(in: .whitespacesAndNewlines)
        model = (m?.isEmpty ?? true) ? nil : m
    }

    /// Title and model on one line: "Compare dropdowns · sonnet".
    public var titleLine: String { model.map { "\(title) · \($0)" } ?? title }

    /// Nil unless the Duckling is running (or Stop was just pressed and the host has not yet said it ended).
    public func stopButton(isRunning: Bool) -> StopButton? {
        switch state {
        case .stopping: return StopButton(label: "Stopping…", isEnabled: false, failure: nil)
        case .stopped: return StopButton(label: "Stopped", isEnabled: false, failure: nil)
        case .idle: return isRunning ? StopButton(label: "Stop", isEnabled: true, failure: nil) : nil
        case .failed(let reason): return isRunning ? StopButton(label: "Stop", isEnabled: true, failure: reason) : nil
        }
    }

    /// Stop was pressed; false when it already is (or was) in flight, so a second press does nothing.
    public mutating func begin() -> Bool {
        if state == .stopping || state == .stopped { return false }
        state = .stopping
        return true
    }

    /// The route answered: nil is success, otherwise its refusal sentence.
    public mutating func finish(failure: String?) {
        state = failure.map { .failed($0.isEmpty ? Self.fallbackFailure : $0) } ?? .stopped
    }

    public static let fallbackFailure = "Couldn\u{2019}t stop this helper."
}
