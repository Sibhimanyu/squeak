import Foundation

/// The session host's own id for a Squeak chat: the bare id in `/native/sessions/:id/...`. The Mac's `SessionKey`
/// carries it behind `NativeAdapter.keyPrefix` ("squeak-native:"), which the host does not know (404). This type is the
/// one place that prefix is stripped, so a client method that takes it can never be handed the prefixed form.
public struct NativeSessionId: Hashable, Sendable, CustomStringConvertible {
    /// The bare id the host knows.
    public let rawValue: String

    /// A bare id from a host payload (`NativeSession.id`, a route answer). A prefixed value is stripped, never kept.
    public init?(host id: String) {
        let bare = id.hasPrefix(NativeAdapter.keyPrefix) ? String(id.dropFirst(NativeAdapter.keyPrefix.count)) : id
        guard !bare.isEmpty else { return nil }
        rawValue = bare
    }

    /// From the app's `SessionKey.hostSessionId` (`squeak-native:<id>`); nil when it is not a Squeak chat's.
    public init?(hostSessionId: String) {
        guard hostSessionId.hasPrefix(NativeAdapter.keyPrefix) else { return nil }
        self.init(host: hostSessionId)
    }

    /// nil when the key is not a Squeak chat (another provider's id, or an empty one).
    public init?(key: SessionKey) { self.init(hostSessionId: key.hostSessionId) }

    public init?(session: HostSession) { self.init(key: session.key) }

    public var description: String { rawValue }
}

extension NativeHostClient {
    /// A call to a route whose first segment is a chat's id.
    func call(
        _ route: NativeRoute, _ session: NativeSessionId, _ segments: String..., query: String = "", body: NativeJSON? = nil,
        timeout: TimeInterval = 8, maybeSent: Bool = false
    ) async throws -> Data {
        try await call(route.method, route.path([session.rawValue] + segments) + query, body: body, timeout: timeout, maybeSent: maybeSent)
    }
}
