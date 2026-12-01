import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct QuietLoaderAndRulesTests {
    private func session(_ extra: String) throws -> DaemonSession {
        let sent = extra.contains("chatStatus") ? "" : #","chatStatus":{"working":false,"busy":false,"recent":true}"#
        return try JSONDecoder().decode(DaemonSession.self, from: Data(#"{"key":"k","state":"working","origin":"conductor"\#(sent)\#(extra)}"#.utf8))
    }

    @Test func hostWaitingIsOptionalAndReachesTheMark() throws {
        let plain = try session(#","chatStatus":{"working":true,"busy":true,"recent":true}"#)
        #expect(plain.hostWaiting == nil)
        let waiting = try session(#","conductorWaiting":true,"chatStatus":{"working":true,"busy":true,"recent":true}"#)
        #expect(waiting.hostWaiting == true)
        let mapped = DaemonAdapter.map(waiting)
        #expect(mapped.backgroundWaiting == true)
        #expect(ChatMark.of(mapped, unread: false)?.quiet == true)
        #expect(ChatMark.of(DaemonAdapter.map(plain), unread: false)?.quiet == false)
    }

    @Test func ruleWordingFollowsTheHost() throws {
        func rule(_ kind: String, _ value: String) throws -> NativeRule {
            try JSONDecoder().decode(NativeRule.self, from: Data(#"{"id":"r","kind":"\#(kind)","value":"\#(value)"}"#.utf8))
        }
        #expect(try rule("tool", "Edit").text == "Edit (any use)")
        #expect(try rule("bash-exact", "npm test").text == "npm test")
        #expect(try rule("bash-prefix", "git status").text == "git status …")
    }
}
