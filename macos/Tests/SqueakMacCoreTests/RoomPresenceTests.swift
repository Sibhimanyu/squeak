import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Room presence and Task dividers")
struct RoomPresenceTests {
    @Test func typingLineTable() {
        #expect(RoomPresence.typingLine([]) == nil)
        #expect(RoomPresence.typingLine(["Asha Rao"]) == "Asha is typing\u{2026}")
        #expect(RoomPresence.typingLine(["Asha", "Ravi"]) == "Asha and Ravi are typing\u{2026}")
        #expect(RoomPresence.typingLine(["Asha", "Ravi", "Kiwi"]) == "Several people are typing\u{2026}")
        #expect(RoomPresence.hereLabel([]) == nil)
        #expect(RoomPresence.hereLabel(["Asha", "Ravi"]) == "Here now: Asha, Ravi")
    }

    @Test func dividersFollowTheThreadIdBetweenTurns() {
        let titles = ["a": "Fix timer drift", "b": "Add tests"]
        let plan = TaskDividers.plan(threadIds: [nil, "a", "a", "b", nil], title: { titles[$0] })
        #expect(plan[0].isEmpty)
        #expect(plan[1] == [TaskDivider(edge: .start, threadId: "a", title: "Fix timer drift")])
        #expect(plan[2].isEmpty)
        #expect(plan[3].map(\.edge) == [.end, .start])
        #expect(plan[3].map(\.threadId) == ["a", "b"])
        #expect(plan[4] == [TaskDivider(edge: .end, threadId: "b", title: "Add tests")])
        #expect(TaskDividers.words(plan[1][0]) == "Task: Fix timer drift")
        #expect(TaskDividers.words(plan[4][0]) == "Add tests: done")
    }
}
