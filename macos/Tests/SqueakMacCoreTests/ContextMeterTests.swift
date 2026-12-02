import Foundation
import Testing

@testable import SqueakMacCore

/// 21.17: the Duck header's "context 72%" meter and its `contextMeter` flag (default off).
struct ContextMeterTests {
    @Test func textIsNilWhenThePercentIsUnknown() {
        #expect(ContextMeter.text(percent: nil) == nil)
        #expect(ContextMeter.text(percent: .nan) == nil)
        #expect(ContextMeter.text(percent: .infinity) == nil)
    }

    @Test func textRoundsAndClamps() {
        #expect(ContextMeter.text(percent: 72) == "context 72%")
        #expect(ContextMeter.text(percent: 71.6) == "context 72%")
        #expect(ContextMeter.text(percent: 0) == "context 0%")
        #expect(ContextMeter.text(percent: -5) == "context 0%")
        #expect(ContextMeter.text(percent: 140) == "context 100%")
    }

    @Test func theFlagIsOnByDefault() {
        let name = "contextMeter-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        #expect(ContextMeter.key == "contextMeter")
        #expect(ContextMeter.isOn(d) == true)
        d.set(false, forKey: "contextMeter")
        #expect(ContextMeter.isOn(d) == false)
        d.set(true, forKey: "contextMeter")
        #expect(ContextMeter.isOn(d) == true)
    }
}
