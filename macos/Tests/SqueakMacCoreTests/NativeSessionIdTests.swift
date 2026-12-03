import Testing
@testable import SqueakMacCore

@Suite struct NativeSessionIdTests {
    @Test func stripsThePrefixOfAKey() {
        let key = SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: "squeak-native:abc123")
        #expect(NativeSessionId(key: key)?.rawValue == "abc123")
    }

    @Test func leavesABareHostIdAlone() {
        #expect(NativeSessionId(host: "abc123")?.rawValue == "abc123")
        #expect(NativeSessionId(host: "squeak-native:abc123")?.rawValue == "abc123")
    }

    @Test func refusesAKeyThatIsNotASqueakChat() {
        let other = SessionKey(provider: "claude", workspaceId: nil, hostSessionId: "abc123")
        #expect(NativeSessionId(key: other) == nil)
        #expect(NativeSessionId(key: SessionKey(provider: "x", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix)) == nil)
        #expect(NativeSessionId(host: "") == nil)
    }
}
