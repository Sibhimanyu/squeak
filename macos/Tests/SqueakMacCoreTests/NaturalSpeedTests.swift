import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct NaturalSpeedTests {
    private func decode(_ json: String) throws -> NaturalVoice {
        try #require(try JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(#"{"natural":\#(json)}"#)).natural)
    }

    @Test func speedIsAlwaysSentAndSnapsToAStep() throws {
        let with = try decode(#"{"installed":true,"enabled":true,"voice":"af_heart","speed":1.2}"#)
        #expect(with.speedStep == 1.2)
        // `speed` is in every `natural` block: one without it is not read.
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(NaturalVoice.self, from: Data(#"{"installed":true,"enabled":true,"voice":"af_heart","engine":"kokoro","emotion":"off","engines":[],"voices":[]}"#.utf8)) }
        let odd = try decode(#"{"installed":true,"enabled":true,"voice":"af_heart","speed":1.07}"#)
        #expect(odd.speedStep == 1.0)
    }

}
