import Foundation

// The queue family of the host client: messages waiting beside a running turn (queued, held, steered).
// Routes: `NativeRoutes` queue. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    private struct Queue: Decodable { var queue: [NativeQueueItem] }
    private struct Pending: Decodable { var pending: [NativePendingItem] }

    public func queue(id: NativeSessionId) async throws -> [NativeQueueItem] {
        try await decode(Queue.self, try await call(NativeRoutes.queueList, id)).queue
    }

    public func removeQueued(id: NativeSessionId, queueId: String) async throws {
        _ = try await call(NativeRoutes.queueRemove, id, queueId)
    }

    public func editQueued(id: NativeSessionId, queueId: String, text: String) async throws {
        _ = try await call(NativeRoutes.queueEdit, id, queueId, body: .object(["text": .string(text)]))
    }

    /// Holds a queued message while it is edited (`held: true`: the host does not send it) or releases it; `text`
    /// saves the edit in the same change. A host that does not know `held` rejects it with 400.
    public func holdQueued(id: NativeSessionId, queueId: String, held: Bool, text: String? = nil) async throws {
        var body: [String: NativeJSON] = ["held": .bool(held)]
        if let text { body["text"] = .string(text) }
        _ = try await call(NativeRoutes.pendingHold, id, queueId, body: .object(body))
    }

    /// Everything waiting beside the running turn (queued messages, steers in flight). No route answers 404.
    public func pending(id: NativeSessionId) async throws -> [NativePendingItem] {
        try await decode(Pending.self, try await call(NativeRoutes.pendingList, id)).pending
    }

    /// Codex: steers the running turn with it and removes it. Claude: 409 "can't steer", and the queue keeps it.
    public func steerQueued(id: NativeSessionId, queueId: String) async throws {
        _ = try await call(NativeRoutes.queueSteer, id, queueId, body: .object([:]), timeout: 20)
    }

    /// A steer waiting on a helper, delivered now: the helper is stopped and the words start the next turn. No route answers 404.
    public func sendSteerNow(id: NativeSessionId, itemId: String) async throws {
        _ = try await call(NativeRoutes.pendingSendNow, id, itemId, body: .object([:]), timeout: 20)
    }
}
