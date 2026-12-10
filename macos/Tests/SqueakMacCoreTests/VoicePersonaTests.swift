import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct VoicePersonaTests {
    private func decode(_ json: String) throws -> VoiceSettings {
        try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(json))
    }

    @Test func theDaemonAlwaysSendsAPersona() throws {
        #expect(try decode(#"{"mode":"gateway"}"#).persona != nil)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data("{}", drop: ["persona"])) }
    }

    @Test func theDescriptionTravelsOnlyWithTheCustomStyleCleanedAndClipped() throws {
        func body(_ persona: VoicePersona) throws -> [String: Any] {
            try #require(JSONSerialization.jsonObject(with: persona.requestBody()) as? [String: Any])
        }
        let terse = try body(VoicePersona(style: .terse, custom: "left over"))
        #expect(terse.count == 1)
        let inner = try #require(terse["persona"] as? [String: Any])
        #expect(inner.count == 1 && inner["style"] as? String == "terse")

        let custom = try body(VoicePersona(style: .custom, custom: "  dry \n and   blunt "))
        let customInner = try #require(custom["persona"] as? [String: Any])
        #expect(customInner["style"] as? String == "custom")
        #expect(customInner["custom"] as? String == "dry and blunt")

        let long = String(repeating: "x", count: 900)
        #expect(VoicePersona.cleaned(long).count == VoicePersona.maxCustomLength)
    }
}
