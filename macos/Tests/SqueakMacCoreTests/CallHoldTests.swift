import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct CallHoldTests {
    private func view(_ json: String) throws -> VoiceSettings { try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(json)) }

    @Test func outOfRangeNumbersArePulledIn() throws {
        let h = try view(#"{"hold":{"graceSeconds":1,"awayAfterSeconds":99999,"sawItAwayAfterSeconds":0,"maxHoldMinutes":500}}"#).hold
        #expect(h?.graceSeconds == 15 && h?.awayAfterSeconds == 900 && h?.sawItAwayAfterSeconds == 30 && h?.maxHoldMinutes == 120)
    }

    @Test func requestBodyCarriesAllFiveKeysAsIntegers() throws {
        let body = CallHold(graceSeconds: 5, maxHoldMinutes: 20).requestBody()
        let json = try #require(try JSONSerialization.jsonObject(with: body) as? [String: [String: Any]])
        let hold = try #require(json["hold"])
        #expect(Set(hold.keys) == ["holdAtMac", "graceSeconds", "awayAfterSeconds", "sawItAwayAfterSeconds", "maxHoldMinutes"])
        #expect(hold["graceSeconds"] as? Int == 15)
        #expect(hold["maxHoldMinutes"] as? Int == 20)
        #expect(hold["holdAtMac"] as? Bool == true)
    }

}
