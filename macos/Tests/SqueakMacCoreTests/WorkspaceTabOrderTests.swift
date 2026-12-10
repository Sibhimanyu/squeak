import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct WorkspaceTabOrderTests {
    @Test func activityCannotReorderExistingTabsAndNewChatsAppend() {
        var tabs = WorkspaceTabOrder()
        tabs.synchronize(workspace: "w", available: ["a", "b", "c"])
        tabs.synchronize(workspace: "w", available: ["c", "a", "b"])
        #expect(tabs.ordered(workspace: "w", available: ["b", "c", "a"]) == ["a", "b", "c"])
        tabs.synchronize(workspace: "w", available: ["d", "c", "a", "b"])
        #expect(tabs.ordered(workspace: "w", available: ["d", "c", "b", "a"]) == ["a", "b", "c", "d"])
    }

    @Test func manualOrderSurvivesRefreshWorkspaceSwitchAndStorage() throws {
        var tabs = WorkspaceTabOrder()
        tabs.synchronize(workspace: "one", available: ["a", "b", "c"])
        tabs.synchronize(workspace: "two", available: ["x", "y"])
        let moved = tabs.move(workspace: "one", source: "c", before: "a", available: ["a", "b", "c"])
        #expect(moved)
        tabs.synchronize(workspace: "one", available: ["b", "a", "c"])
        let restored = try JSONDecoder().decode(WorkspaceTabOrder.self, from: JSONEncoder().encode(tabs))
        #expect(restored.ordered(workspace: "one", available: ["a", "b", "c"]) == ["c", "a", "b"])
        #expect(restored.ordered(workspace: "two", available: ["y", "x"]) == ["x", "y"])
    }

    @Test func partialSnapshotsDoNotEraseRememberedPositions() {
        var tabs = WorkspaceTabOrder()
        tabs.synchronize(workspace: "w", available: ["a", "b", "c"])
        tabs.synchronize(workspace: "w", available: ["c", "a"])
        #expect(tabs.ordered(workspace: "w", available: ["c", "a"]) == ["a", "c"])
        tabs.synchronize(workspace: "w", available: ["c", "b", "a"])
        #expect(tabs.ordered(workspace: "w", available: ["c", "b", "a"]) == ["a", "b", "c"])
    }

}
