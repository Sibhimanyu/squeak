import Foundation

/// 05.18 stage B: the rules `PondRoomModel` followed inline that need no host, so they are tested. The model keeps the
/// state and the host calls; these decide.

/// Read/unread bookkeeping for one pond's Room.
public enum RoomVisit {
    /// Where "read up to" is remembered per pond on this Mac.
    public static func seenKey(projectId: String) -> String { "squeak.room.seenAt.\(projectId)" }

    /// What to remember on leaving the Room (its newest thing), or nil when it is not newer than what is stored.
    public static func markToWrite(newest: Int64?, stored: Int64?) -> Int64? {
        guard let newest, newest > (stored ?? 0) else { return nil }
        return newest
    }
}

/// What may be posted to the Room.
public enum RoomPostRules {
    public static func clean(_ text: String) -> String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// Needs words or attachments; a Member's message is words only (their files stay on the Mac they were attached on).
    public static func accepts(text: String, attachmentCount: Int, member: Bool) -> Bool {
        guard !clean(text).isEmpty || attachmentCount > 0 else { return false }
        return !member || attachmentCount == 0
    }
}

/// The sentence a Member sees while the Owner's Mac is away.
public enum RoomOwnerLine {
    public static let away = "The Owner\u{2019}s Mac is offline; Ducks will pick this up when it\u{2019}s back"

    /// A stream frame: nil clears the sentence, an empty one is the standard sentence.
    public static func streamed(_ line: String?) -> String? { line.map { $0.isEmpty ? away : $0 } }

    /// A queued message's answer: the Owner's own sentence when it sent one.
    public static func queued(_ line: String?) -> String { line ?? away }
}

/// A plain keyed get-or-create registry: the first ask for a key makes the value, later asks return the same one.
public struct KeyedRegistry<Value> {
    private var values: [String: Value] = [:]
    public init() {}
    public mutating func value(for key: String, make: () -> Value) -> Value {
        if let v = values[key] { return v }
        let v = make()
        values[key] = v
        return v
    }
}
