import Foundation

// Member Room v3: what became of a decision a Member pressed on a card. The Member's own daemon computes it (pending, applied,
// refused, failed) and sends it in the 202 body (`decision`), in the page (`decisions`) and on the stream (`event: decision`). The
// Mac keeps them by `key` and draws the state; it decides nothing.

public struct MemberDecision: Sendable, Equatable, Decodable {
    public enum State: String, Sendable, Equatable { case pending, applied, refused, failed }
    /// The press's idempotency key: one decision, however many times its state arrives.
    public var key: String
    public var taskId: String
    public var action: String
    public var requestId: String?
    public var at: Int64
    public var state: State
    /// The words to show: "Sent. Waiting for Sam's Mac.", the Owner's refusal, "Couldn't send. Try again."
    public var line: String?

    public init(key: String, taskId: String, action: String = "", requestId: String? = nil, at: Int64 = 0, state: State, line: String? = nil) {
        self.key = key; self.taskId = taskId; self.action = action; self.requestId = requestId; self.at = at; self.state = state; self.line = line
    }

    private enum CodingKeys: String, CodingKey { case key, taskId, action, requestId, at, state, line }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        taskId = try c.decode(String.self, forKey: .taskId)
        // An unknown state is no decision: the Mac would not know whether to hold or free the buttons.
        guard let s = (try? c.decode(String.self, forKey: .state)).flatMap(State.init(rawValue:)) else {
            throw DecodingError.dataCorruptedError(forKey: .state, in: c, debugDescription: "state")
        }
        state = s
        action = (try? c.decode(String.self, forKey: .action)) ?? ""
        requestId = (try? c.decode(String.self, forKey: .requestId)).flatMap { $0.isEmpty ? nil : $0 }
        at = WorkWire.ms(c, .at) ?? 0
        line = (try? c.decode(String.self, forKey: .line)).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
    }

    /// Whether the Owner's Mac has not answered yet: the card's buttons stay held.
    public var isPending: Bool { state == .pending }
    /// The line a refused or failed decision shows (the error colour); nil for the other states.
    public var errorLine: String? {
        switch state {
        case .refused, .failed: line ?? (state == .failed ? "Couldn\u{2019}t send. Try again." : "That did not go through.")
        case .pending, .applied: nil
        }
    }

    /// Reads a decision from a body or frame; nil when it is not one.
    public static func decode(_ data: Data) -> MemberDecision? { try? JSONDecoder().decode(MemberDecision.self, from: data) }
}

/// A Member's decisions kept by key.
public struct MemberDecisions: Sendable, Equatable {
    public private(set) var byKey: [String: MemberDecision] = [:]
    public init() {}

    /// A newer state replaces the held one; a late `pending` never undoes a settled state.
    public mutating func upsert(_ d: MemberDecision) {
        if let held = byKey[d.key], !held.isPending, d.isPending { return }
        byKey[d.key] = d
    }

    /// The decision pressed last on any of these Tasks (a split card's press is kept under the child's id).
    public func latest(forTasks ids: [String]) -> MemberDecision? {
        byKey.values.filter { ids.contains($0.taskId) }.max { ($0.at, $0.key) < ($1.at, $1.key) }
    }
}
