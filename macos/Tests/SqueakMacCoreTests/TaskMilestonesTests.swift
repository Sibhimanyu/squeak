import Foundation
import Testing

@testable import SqueakMacCore

// 29.1. Fixtures/room-cards/task-milestones.json is byte for byte src/shared/fixtures/task-milestones.json, which the web draws
// too (webapp/test/task-milestones.test.tsx; a vitest check keeps the two copies equal). The host decided the points; the Mac only draws.
@Suite("Task card Milestones")
struct TaskMilestonesTests {
    private func fixture() throws -> RoomTask {
        let url = try #require(Bundle.module.url(forResource: "task-milestones", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode(RoomTask.self, from: Data(contentsOf: url))
    }

    @Test func theFixtureDecodesItsPointsAndDetails() throws {
        let task = try fixture()
        #expect(task.milestonePoints == ["Done: draw the icons", "Pull request #41 is merged", "Version 2.4.0 is released", "Next: update the website"])
        #expect(task.milestoneDetails == "Done: sketch the set\nDone: draw the icons\nPull request #41 is merged\nVersion 2.4.0 is released")
    }

    @Test func theCardCarriesThemAsDrawn() throws {
        let task = try fixture()
        let card = try #require(RoomTasks.card(for: task, among: [task]))
        #expect(card.milestonePoints == task.milestonePoints)
        #expect(card.milestoneDetails == task.milestoneDetails)
    }

    @Test func aTaskWithNoneHasNoneAndAMalformedCardDropsOnlyItself() throws {
        let bare = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t","messageId":"m","state":"working"}"#.utf8))
        #expect(bare.milestonePoints.isEmpty && bare.milestoneDetails == nil)
        let bad = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t","messageId":"m","state":"working","milestoneCard":{"points":3}}"#.utf8))
        #expect(bad.id == "t" && bad.milestonePoints.isEmpty)
        let task = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t","messageId":"m","state":"working","milestoneCard":{"points":["One is done"]}}"#.utf8))
        #expect(task.milestonePoints == ["One is done"] && task.milestoneDetails == nil)
    }
}
