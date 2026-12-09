import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct CallNewChatModelTests {
    private let models = [
        DaemonChatModel(id: "opus", agent: "claude", label: "Opus 5.5", levels: ["low", "high", "xhigh"], defaultLevel: "high"),
        DaemonChatModel(id: "haiku", agent: "claude", label: "Haiku", levels: []),
    ]
    private func view(_ json: String) throws -> VoiceSettings { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(json)) }

    @Test func decodesThePickAndThePresets() throws {
        let v = try view(#"{"newChatModel":{"id":"opus","level":"low"},"chatModels":[{"id":"opus","agent":"claude","label":"Opus 5.5","levels":["low"],"defaultLevel":"low"},{"bad":1}]}"#)
        #expect(v.newChatModel == CallNewChatModel(id: "opus", level: "low"))
        #expect(v.chatModels?.map(\.id) == ["opus"])
        #expect(try view(#"{"newChatModel":null,"chatModels":[]}"#).newChatModel == nil)
    }

    @Test func requestBodyCarriesThePickOrNull() throws {
        let some = try #require(try JSONSerialization.jsonObject(with: CallNewChatModel.requestBody(.init(id: "opus", level: "high"))) as? [String: Any])
        let inner = try #require(some["newChatModel"] as? [String: String])
        #expect(inner == ["id": "opus", "level": "high"])
        let none = try #require(try JSONSerialization.jsonObject(with: CallNewChatModel.requestBody(nil)) as? [String: Any])
        #expect(none["newChatModel"] is NSNull)
        let noLevel = try #require(try JSONSerialization.jsonObject(with: CallNewChatModel.requestBody(.init(id: "haiku"))) as? [String: Any])
        #expect((noLevel["newChatModel"] as? [String: String]) == ["id": "haiku"])
    }

    @Test func callFlowRequestBodyCarriesExactlyOneKey() throws {
        let a = try #require(try JSONSerialization.jsonObject(with: VoiceSettings.offerWaitingChatBody(true)) as? [String: Bool])
        #expect(a == ["offerWaitingChat": true])
    }
}
