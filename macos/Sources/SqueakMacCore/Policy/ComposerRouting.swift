import Foundation

/// Unsent composer text, kept per chat so a dismissal loses nothing and a draft can never
/// follow the user into a different chat.
public struct ComposerDrafts: Sendable, Equatable {
    private var byTarget: [SessionKey: String] = [:]
    /// Text typed before any chat was chosen. It belongs to no chat until the user picks one.
    private var unassigned = ""

    public init() {}

    /// The slot for text typed before any chat was chosen, in a persisted snapshot.
    public static let unassignedKey = SessionKey(provider: "quick", hostSessionId: "unassigned")

    /// Every unsent draft, for persisting across a relaunch (the unassigned text under `unassignedKey`).
    public var entries: [SessionKey: String] {
        var out = byTarget
        if !unassigned.isEmpty { out[Self.unassignedKey] = unassigned }
        return out
    }

    public init(entries: [SessionKey: String]) {
        for (k, v) in entries where !v.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            if k == Self.unassignedKey { unassigned = v } else { byTarget[k] = v }
        }
    }

    public func text(for key: SessionKey?) -> String {
        guard let key else { return unassigned }
        return byTarget[key] ?? ""
    }

    /// Whitespace-only text is not a draft. With no chat, it goes to the unassigned slot.
    public mutating func stash(_ text: String, for key: SessionKey?) {
        let value = text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : text
        guard let key else { unassigned = value ?? ""; return }
        byTarget[key] = value
    }
}

public enum NotificationRouting {
    /// The chat a notification response opens the composer for. A dismissal opens nothing, and a
    /// missing or malformed session id opens nothing. Typed text from an old inline Reply action
    /// is never read, so a notification delivered by an older version cannot send anything.
    public static func sessionToOpen(dismissed: Bool, session: String?) -> SessionKey? {
        guard !dismissed, let session else { return nil }
        return SessionKey(stringValue: session)
    }
}

/// What an app reopen (Spotlight, Finder, the Dock, `open`, and the activation a clicked notification
/// causes) does. The notification response and the reopen arrive in either order, so the reopen waits a
/// moment (`QuickComposerController.scheduleReopen`): a notification's explicit target wins and shows the
/// quick composer, and a plain click on the app opens the conversation window.
public enum ReopenPolicy {
    public enum Action: Equatable { case none, showConversation }

    public static func action(hasOrdinaryWindow: Bool) -> Action {
        hasOrdinaryWindow ? .none : .showConversation
    }

    /// The same, but a reopen that is the echo of Squeak opening itself (to take the menu bar) is no click:
    /// left alone it reopened a window the person had just closed.
    public static func action(hasOrdinaryWindow: Bool, selfOpenAt: Date?, now: Date) -> Action {
        if let selfOpenAt, now.timeIntervalSince(selfOpenAt) < ActivationRules.selfOpenEcho { return .none }
        return action(hasOrdinaryWindow: hasOrdinaryWindow)
    }
}

/// Holds notification clicks that arrive before anything can open the composer (a cold launch
/// delivers the response before the model has set its handler). Only the latest click matters.
public struct PendingOpens: Sendable {
    private var pending: SessionKey?
    public init() {}

    /// Returns the key to open now, or nil when it was kept for `drain`.
    public mutating func deliver(_ key: SessionKey, handlerReady: Bool) -> SessionKey? {
        if handlerReady { return key }
        pending = key
        return nil
    }

    public mutating func drain() -> SessionKey? {
        defer { pending = nil }
        return pending
    }
}
