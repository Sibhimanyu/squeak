import Foundation

// The settings family of the host client: the agent settings the host keeps (claude.ai connectors, the Task decider model).
// Routes: `NativeRoutes` settings. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    /// `GET /native/agent-settings`: whether chats may use the claude.ai account's connectors; nil when the host is older.
    public func claudeAiConnectors() async throws -> Bool? {
        do {
            let data = try await call(NativeRoutes.agentSettingsGet)
            return (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["claudeAiConnectors"] as? Bool
        } catch NativeHostError.http(404, _) { return nil }
    }

    /// `PUT /native/agent-settings`: false when the host is older than the route.
    @discardableResult
    public func setClaudeAiConnectors(_ on: Bool) async throws -> Bool {
        do { _ = try await call(NativeRoutes.agentSettingsSet, body: .object(["claudeAiConnectors": .bool(on)])); return true }
        catch NativeHostError.http(404, _) { return false }
    }

    /// `GET /native/agent-settings`: who settles an unsure Task routing, "on-device" or "haiku"; nil when the host is older.
    public func deciderModel() async throws -> String? {
        do {
            let data = try await call(NativeRoutes.agentSettingsGet)
            return (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["deciderModel"] as? String
        } catch NativeHostError.http(404, _) { return nil }
    }

    /// `PUT /native/agent-settings` with `deciderModel` ("on-device" or "haiku"): false when the host cannot take it.
    @discardableResult
    public func setDeciderModel(_ value: String) async throws -> Bool {
        do { _ = try await call(NativeRoutes.agentSettingsSet, body: .object(["deciderModel": .string(value)])); return true }
        catch NativeHostError.http(404, _) { return false }
        catch NativeHostError.http(400, _) { return false }
    }

    /// `GET /native/notification-choices`: what notifies this person and whether the daemon applies it; nil when the host has no such route (404).
    public func notificationChoices() async throws -> NotificationChoicesReading? {
        do { return NotificationChoicesReading(data: try await call(NativeRoutes.notificationChoicesGet)) }
        catch NativeHostError.http(404, _) { return nil }
    }

    /// `PUT /native/notification-choices` with only the changed key; the answer is the whole saved state (replace local state with it).
    /// A refusal (400, a sentence from the host) throws `NativeHostError.http`.
    public func setNotificationChoice(_ key: NotificationChoiceKey, _ on: Bool) async throws -> NotificationChoicesReading {
        let body = NotificationChoices.patch(key, on).mapValues { NativeJSON.bool($0) }
        return NotificationChoicesReading(data: try await call(NativeRoutes.notificationChoicesSet, body: .object(body)))
    }
}
