import Testing
@testable import SqueakMacCore

@Suite struct NativeSessionIdTests {
    @Test func stripsThePrefixOfAKey() {
        let key = SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: "squeak-native:abc123")
        #expect(NativeSessionId(key: key)?.rawValue == "abc123")
    }

}
