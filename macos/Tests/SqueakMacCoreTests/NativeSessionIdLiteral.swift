@testable import SqueakMacCore

/// Tests name chats by literal (`id: "s1"`); production code can only build the id from a key or a host payload.
extension NativeSessionId: ExpressibleByStringLiteral {
    public init(stringLiteral value: String) { self = NativeSessionId(host: value)! }
}
