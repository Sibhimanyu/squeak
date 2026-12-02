import Foundation

// The client idempotency key of a Room action (21.7b; the daemon takes it since 21.7a): a post, a Task action and an Ask
// answer carry a `key` in the body. After an uncertain failure (timeout, dropped connection, no answer) the same action
// sent again carries the SAME key, so the host does it once; a new action gets a fresh key. The pending key is kept by
// what the action is (its scope), in the client's shared store, so a retry from a freshly built `RoomClient` finds it.

/// Pending keys by action scope. A reference type: every copy of a `NativeHostClient` shares one.
final class ActionKeyStore: @unchecked Sendable {
    private let lock = NSLock()
    private var pending: [String: String] = [:]
    private let generate: @Sendable () -> String

    init(generate: @escaping @Sendable () -> String) { self.generate = generate }

    /// The same JSON always prints the same (sorted keys), so the same action finds its pending key.
    static func fingerprint(_ json: NativeJSON) -> String {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return (try? e.encode(json)).map { String(decoding: $0, as: UTF8.self) } ?? ""
    }

    /// The key waiting for this action, or a fresh one that now waits.
    func key(for scope: String) -> String {
        lock.withLock {
            if let k = pending[scope] { return k }
            let k = generate()
            pending[scope] = k
            return k
        }
    }

    func clear(_ scope: String) { lock.withLock { _ = pending.removeValue(forKey: scope) } }

    var pendingCount: Int { lock.withLock { pending.count } }
}

extension NativeHostClient {
    /// Runs `operation` with the action's key. A success or an answer from the host (a refusal is final) clears the key;
    /// anything else (timeout, lost connection, host down, no token) keeps it for the retry.
    func keyed<T>(_ scope: String, _ operation: (String) async throws -> T) async throws -> T {
        let key = actionKeys.key(for: scope)
        do {
            let result = try await operation(key)
            actionKeys.clear(scope)
            return result
        } catch NativeHostError.http(let status, let message) {
            actionKeys.clear(scope)
            throw NativeHostError.http(status, message)
        }
    }
}
