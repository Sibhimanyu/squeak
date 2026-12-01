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
}
