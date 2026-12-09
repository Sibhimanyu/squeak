import XCTest
@testable import SqueakMacCore
import Testing

final class WorkbenchLocationTests: XCTestCase {
    private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

    func testRecallPerPondAndWorkspace() {
        var m = PlaceMemory()
        m.remember(.chat(key("a")), pond: "p1", workspace: "w1")
        m.remember(.chat(key("b")), pond: "p1", workspace: "w2")
        m.remember(.chat(key("c")), pond: "p2", workspace: "w3")
        XCTAssertEqual(m.lastChat(pond: "p1"), key("b"))
        XCTAssertEqual(m.lastChat(pond: "p2"), key("c"))
        XCTAssertEqual(m.lastChat(workspace: "w1"), key("a"))
        XCTAssertEqual(m.lastChat(workspace: "w2"), key("b"))
        XCTAssertNil(m.lastChat(pond: "p3"))
        m.remember(.pondHome(pond: "p1"), pond: "p1", workspace: nil)
        m.remember(.home, pond: "p1", workspace: "w1")
        XCTAssertEqual(m.lastChat(pond: "p1"), key("b"), "only chats are remembered")
    }

    func testPondsAreMatchedByKeyNotName() {
        var m = PlaceMemory()
        m.remember(.chat(key("a")), pond: "id-1", workspace: nil)
        XCTAssertNil(m.lastChat(pond: "Squeak"))
        XCTAssertNil(m.lastChat(pond: ""))
    }

    func testPruneDropsDeletedSessions() {
        var m = PlaceMemory()
        m.remember(.chat(key("a")), pond: "p1", workspace: "w1")
        m.remember(.chat(key("b")), pond: "p2", workspace: "w2")
        m.prune(existing: [key("b")])
        XCTAssertNil(m.lastChat(pond: "p1"))
        XCTAssertNil(m.lastChat(workspace: "w1"))
        XCTAssertEqual(m.lastChat(pond: "p2"), key("b"))
        XCTAssertEqual(m.lastChat(workspace: "w2"), key("b"))
    }

    func testCodableRoundTripThroughDefaults() throws {
        var m = PlaceMemory()
        m.remember(.chat(SessionKey(provider: "claude", installation: "local", workspaceId: "w", hostSessionId: "s")), pond: "p", workspace: "w")
        let suite = UserDefaults(suiteName: "WorkbenchLocationTests-\(UUID().uuidString)")!
        m.save(suite)
        XCTAssertEqual(PlaceMemory.load(suite), m)
        XCTAssertEqual(PlaceMemory.load(UserDefaults(suiteName: "WorkbenchLocationTests-empty-\(UUID().uuidString)")!), PlaceMemory())
    }

    func testRestoreMarkerCarriesTheLocation() throws {
        for place in [WorkbenchLocation.chat(key("a")), .settings(.iphone), .usage, .pondHome(pond: "p"), .archived] {
            let m = UpdateRestoreMarker(fromVersion: "2.0.0", window: .conversation, location: place, savedAt: Date(timeIntervalSince1970: 1000))
            let back = try XCTUnwrap(UpdateRestoreMarker.decode(m.encoded()))
            XCTAssertEqual(back, m)
            XCTAssertEqual(back.restoredLocation, place)
        }
    }

    // MARK: A location never points at a pond that is gone

    func testLeaveClearsEveryPlaceThatPointedAtThePond() {
        let live: Set<String>? = ["keep"]
        XCTAssertEqual(WorkbenchLocation.pondHome(pond: "gone").prune(livePonds: live), .home)
        XCTAssertEqual(WorkbenchLocation.pondSettings(pond: "gone").prune(livePonds: live), .home)
        XCTAssertEqual(WorkbenchLocation.pondThread(pond: "gone", pondId: "x", threadId: "t").prune(livePonds: live), .home)
        XCTAssertEqual(WorkbenchLocation.compose(.newThread, pond: "gone", workspace: nil).prune(livePonds: live), .home)
        XCTAssertEqual(WorkbenchLocation.pondHome(pond: "keep").prune(livePonds: live), .pondHome(pond: "keep"))
        XCTAssertEqual(WorkbenchLocation.archived.prune(livePonds: live), .archived)
        XCTAssertEqual(WorkbenchLocation.chat(key("a")).prune(livePonds: live), .chat(key("a")))

        var memory = PlaceMemory()
        memory.remember(.chat(key("a")), pond: "gone", workspace: nil)
        memory.remember(.chat(key("b")), pond: "keep", workspace: nil)
        memory.prune(livePonds: live)
        XCTAssertNil(memory.lastChat(pond: "gone"))
        XCTAssertEqual(memory.lastChat(pond: "keep"), key("b"))
    }

    func testBackAfterLeaveNeverReachesThePond() {
        var h = NavHistory<WorkbenchLocation>()
        h.visit(nil)
        h.visit(.pondHome(pond: "gone"))
        h.visit(.pondSettings(pond: "gone"))
        h.visit(.pondHome(pond: "keep"))
        h.visit(nil)
        h.prune(keeping: { $0 == nil || $0!.prune(livePonds: ["keep"]) == $0! })
        var seen: [WorkbenchLocation?] = []
        while case .some(let place) = h.back() { seen.append(place) }
        XCTAssertEqual(seen.count, 2)
        XCTAssertFalse(seen.contains { $0?.pondKey == "gone" })
        XCTAssertEqual(seen.first ?? nil, .pondHome(pond: "keep"))
        XCTAssertFalse(h.canGoBack)
    }

}

@Suite struct WorkspaceKeyedTests {
    private func ref(_ s: String) -> DucklingRef { DucklingRef(session: SessionKey(provider: "claude", hostSessionId: s), taskId: "d") }

    @Test func eachWorkspaceRecallsItsOwnSelection() {
        var k = WorkspaceKeyed<DockDucklings>(fallback: DockDucklings())
        k.switchTo("a")
        k.current.open(ref("1"), in: .centre)
        k.switchTo("b")
        #expect(k.current.selected[.centre] == nil)
        k.current.open(ref("2"), in: .right)
        k.switchTo("a")
        #expect(k.current.selected[.centre] == ref("1"))
        #expect(k.current.selected[.right] == nil)
        k.switchTo("b")
        #expect(k.current.selected[.right] == ref("2"))
    }

}
