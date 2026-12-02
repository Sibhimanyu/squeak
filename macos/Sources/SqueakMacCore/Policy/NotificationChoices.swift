import Foundation

// What the Settings rows for "what notifies me" show and send (19.15). It owns the rows, the defaults when the daemon says
// nothing, the lenient reading of the daemon's `{choices, enabled}` and the one-key patch body. It must not make a request or draw.

public enum NotificationChoiceKey: String, CaseIterable, Sendable {
    case mentions, needsYou, myTasksFinishing, anyTaskFinishing

    /// The daemon's own defaults (`src/native/notification-choices.ts`): on, on, on, off.
    public var defaultOn: Bool { self != .anyTaskFinishing }
}

public struct NotificationChoiceRow: Equatable, Sendable, Identifiable {
    public let key: NotificationChoiceKey
    public let title: String
    public let detail: String?
    public var id: String { key.rawValue }
}

public struct NotificationChoices: Equatable, Sendable {
    public private(set) var values: [NotificationChoiceKey: Bool]

    /// What each row shows when the daemon has said nothing.
    public static let defaults = NotificationChoices(values: Dictionary(uniqueKeysWithValues: NotificationChoiceKey.allCases.map { ($0, $0.defaultOn) }))

    /// The rows in order, in plain words.
    public static let rows: [NotificationChoiceRow] = [
        NotificationChoiceRow(key: .mentions, title: "Mentions", detail: nil),
        NotificationChoiceRow(key: .needsYou, title: "Needs you", detail: nil),
        NotificationChoiceRow(key: .myTasksFinishing, title: "My Tasks finishing", detail: nil),
        NotificationChoiceRow(
            key: .anyTaskFinishing, title: "Any Task finishing",
            detail: "Other people's Tasks only reach this Mac when they run here: Squeak only sees the chats on this Mac finish."),
    ]

    public func isOn(_ key: NotificationChoiceKey) -> Bool { values[key] ?? key.defaultOn }

    /// This value with one choice changed (what a toggle shows at once).
    public func setting(_ key: NotificationChoiceKey, _ on: Bool) -> NotificationChoices {
        var copy = self
        copy.values[key] = on
        return copy
    }

    /// The body of the change: only the key that changed.
    public static func patch(_ key: NotificationChoiceKey, _ on: Bool) -> [String: Bool] { [key.rawValue: on] }

    /// A choice the daemon sent as a non-boolean, and a key we do not know, are ignored: the row keeps its default.
    init(json: Any?) {
        var out = NotificationChoices.defaults.values
        if let object = json as? [String: Any] {
            for key in NotificationChoiceKey.allCases { if let on = object[key.rawValue] as? Bool { out[key] = on } }
        }
        values = out
    }

    private init(values: [NotificationChoiceKey: Bool]) { self.values = values }
}

/// The daemon's `{choices, enabled}`: the section shows only when `enabled` (the daemon flag `notificationChoices`) is true.
public struct NotificationChoicesReading: Equatable, Sendable {
    public var choices: NotificationChoices
    public var enabled: Bool

    public init(data: Data) {
        let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        choices = NotificationChoices(json: object?["choices"])
        enabled = object?["enabled"] as? Bool ?? false
    }
}
