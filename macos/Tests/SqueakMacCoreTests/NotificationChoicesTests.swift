import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct NotificationChoicesTests {
    private func reading(_ json: String) -> NotificationChoicesReading { NotificationChoicesReading(data: Data(json.utf8)) }

    @Test func rowsAreInPlainWordsInOrder() {
        #expect(NotificationChoices.rows.map(\.title) == ["Mentions", "Needs you", "My Tasks finishing", "Any Task finishing"])
        #expect(NotificationChoices.rows.map(\.key) == NotificationChoiceKey.allCases)
        #expect(NotificationChoices.rows.last?.detail?.contains("run here") == true)
    }

    @Test func theDaemonSayingNothingGivesTheDefaults() {
        for r in [reading("{}"), reading("not json"), reading(#"{"choices":null}"#)] {
            #expect(r.enabled == false)
            #expect(r.choices == .defaults)
        }
        #expect(NotificationChoices.defaults.isOn(.mentions) && NotificationChoices.defaults.isOn(.needsYou) && NotificationChoices.defaults.isOn(.myTasksFinishing))
        #expect(!NotificationChoices.defaults.isOn(.anyTaskFinishing))
    }

    @Test func aReadingKeepsWhatItSaysAndIgnoresTheRest() {
        let r = reading(#"{"choices":{"mentions":false,"anyTaskFinishing":true,"needsYou":"yes","extra":true},"enabled":true}"#)
        #expect(r.enabled)
        #expect(!r.choices.isOn(.mentions))
        #expect(r.choices.isOn(.needsYou))
        #expect(r.choices.isOn(.anyTaskFinishing))
    }

    @Test func enabledMustBeTrueToShow() {
        #expect(reading(#"{"choices":{},"enabled":"true"}"#).enabled == false)
        #expect(reading(#"{"choices":{},"enabled":false}"#).enabled == false)
    }

    @Test func aChangeIsOnlyTheChangedKey() {
        #expect(NotificationChoices.patch(.needsYou, false) == ["needsYou": false])
        let changed = NotificationChoices.defaults.setting(.anyTaskFinishing, true)
        #expect(changed.isOn(.anyTaskFinishing) && changed.isOn(.mentions))
        #expect(NotificationChoices.defaults.isOn(.anyTaskFinishing) == false)
    }
}
