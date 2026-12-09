import SqueakCore
import XCTest
@testable import SqueakUI

/// Publishing only what changed, and Home's memoized lists.
final class SnapshotSlicesTests: XCTestCase {
    private func chat(_ key: String, _ state: String = "finished", repo: String = "storefront", at: String = "2026-10-19T10:00:00Z",
                      message: String? = "done") -> PhoneSnapshot.Session {
        var s = PhoneSnapshot.Session(key: key, conductorSessionId: key, label: "\(repo) · \(key)", agent: "claude", state: state,
                                      lastActivityAt: at, detail: nil, git: nil, contextPercent: nil, turnId: "t", message: message,
                                      choices: nil, title: key)
        s.pond = .init(id: repo, name: repo)
        return s
    }

    private func view(_ sessions: [PhoneSnapshot.Session], recent: [PhoneSnapshot.Session]? = nil) -> PhoneSnapshot {
        PhoneSnapshot(v: 1, mac: "Mac", generatedAt: "2026-10-19T10:00:00Z", duck: .init(blockedCount: 0, workingCount: 0),
                      sessions: sessions, recent: recent)
    }

    func testUnchangedViewPublishesNothing() {
        let v = view([chat("a"), chat("b")])
        let first = SnapshotPlan.make(view: v, previousView: nil, previous: nil)
        let again = SnapshotPlan.make(view: v, previousView: v, previous: first.slices)
        XCTAssertFalse(again.changedAnything)
    }

    func testOnlyTheChangedChatIsPublished() {
        let before = view([chat("a"), chat("b")])
        let first = SnapshotPlan.make(view: before, previousView: nil, previous: nil)
        let after = view([chat("a"), chat("b", "working")])
        let plan = SnapshotPlan.make(view: after, previousView: before, previous: first.slices)
        XCTAssertEqual(Set(plan.changedSessions.keys), ["b"])
        XCTAssertTrue(plan.removedSessions.isEmpty)
        XCTAssertTrue(plan.homeChanged)
        XCTAssertFalse(plan.controlsChanged)
    }

    func testRemovedChatIsReportedAndActiveWinsOverRecent() {
        let before = view([chat("a")], recent: [chat("b")])
        let first = SnapshotPlan.make(view: before, previousView: nil, previous: nil)
        let after = view([chat("b", "working")], recent: [chat("b")])
        let plan = SnapshotPlan.make(view: after, previousView: before, previous: first.slices)
        XCTAssertEqual(plan.removedSessions, ["a"])
        XCTAssertEqual(plan.slices.sessions["b"]?.state, "working")
        XCTAssertEqual(plan.slices.home.recent.count, 0)
    }

    func testAViewWithNoPondsKeepsTheLastPondsAndEachChatsPond() {
        var warm = view([chat("a", repo: "shop"), chat("b", repo: "docs")])
        warm.ponds = [.init(id: "shop", name: "shop", shared: false, members: []), .init(id: "docs", name: "docs", shared: false, members: [])]
        let first = SnapshotPlan.make(view: warm, previousView: nil, previous: nil)
        // The next view: ponds gone and the chats' refs with them (a cold Mac cache).
        var cold = view([chat("a", repo: "shop"), chat("b", repo: "docs"), chat("c", repo: "shop")])
        cold.sessions = cold.sessions.map { var s = $0; s.pond = nil; return s }
        let plan = SnapshotPlan.make(view: cold, previousView: warm, previous: first.slices)
        XCTAssertEqual(plan.slices.home.ponds.map(\.id), ["shop", "docs"])
        let lists = HomeLists.make(home: plan.slices.home, hidden: [:], seen: [:])
        XCTAssertEqual(lists.built.ponds.map(\.id), ["shop", "docs"])
        XCTAssertEqual(lists.built.item("shop")?.sessions.map(\.key), ["a"])
        XCTAssertEqual(lists.built.other.map(\.key), ["c"])
        // A chat the phone never saw in a pond has none to keep, and with no ponds ever seen everything is Other.
        let never = SnapshotPlan.make(view: cold, previousView: nil, previous: nil)
        XCTAssertTrue(never.slices.home.ponds.isEmpty)
        XCTAssertEqual(HomeLists.make(home: never.slices.home, hidden: [:], seen: [:]).built.other.count, 3)
    }





    func testProjectsAreNewestFirstAcrossActiveAndQuiet() {
        let home = HomeSlice(view([chat("a", repo: "old-active", at: "2026-10-19T08:00:00Z")],
                                  recent: [chat("q", repo: "newer-quiet", at: "2026-10-19T09:00:00Z"),
                                           chat("r", repo: "oldest", at: "2026-10-01T09:00:00Z")]))
        let lists = HomeLists.make(home: home, hidden: [:], seen: [:])
        XCTAssertEqual(lists.projects.map(\.name), ["newer-quiet", "old-active", "oldest"])
    }


    func testStableIndexedKeepsIdsAsItemsAreAppended() {
        let small = StableIndexed.make(["x", "y"], first: 5)
        let grown = StableIndexed.make(["x", "y", "z"], first: 5)
        XCTAssertEqual(small.map(\.id), [5, 6])
        XCTAssertEqual(Array(grown.map(\.id).prefix(2)), small.map(\.id))
    }
}

final class StableOrderTests: XCTestCase {
    private func keys(_ items: [String], _ previous: [String]) -> [String] {
        StableOrder.arrange(items, previous: previous) { $0 }
    }


    func testAChatThatWorkedDoesNotJumpToTheTop() {
        // "a" became the newest, but the page already showed c, b, a: it holds still.
        XCTAssertEqual(keys(["a", "c", "b"], ["c", "b", "a"]), ["c", "b", "a"])
    }

}
