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

    @Test func aChangeIsOnlyTheChangedKey() {
        #expect(NotificationChoices.patch(.needsYou, false) == ["needsYou": false])
        let changed = NotificationChoices.defaults.setting(.anyTaskFinishing, true)
        #expect(changed.isOn(.anyTaskFinishing) && changed.isOn(.mentions))
        #expect(NotificationChoices.defaults.isOn(.anyTaskFinishing) == false)
    }
}
