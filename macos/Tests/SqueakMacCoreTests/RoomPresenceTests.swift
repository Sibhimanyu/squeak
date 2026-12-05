import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Room presence")
struct RoomPresenceTests {
    @Test func typingLineTable() {
        #expect(RoomPresence.typingLine([]) == nil)
        #expect(RoomPresence.typingLine(["Asha Rao"]) == "Asha is typing\u{2026}")
        #expect(RoomPresence.typingLine(["Asha", "Ravi"]) == "Asha and Ravi are typing\u{2026}")
        #expect(RoomPresence.typingLine(["Asha", "Ravi", "Kiwi"]) == "Several people are typing\u{2026}")
        #expect(RoomPresence.hereLabel([]) == nil)
        #expect(RoomPresence.hereLabel(["Asha", "Ravi"]) == "Here now: Asha, Ravi")
    }
}
