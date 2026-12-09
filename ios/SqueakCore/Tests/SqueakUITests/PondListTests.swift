import Foundation
import SqueakCore
import XCTest
@testable import SqueakUI

final class PondListTests: XCTestCase {
    private func chat(_ key: String, _ state: String = "idle", repo: String = "shop", branch: String = "main", hour: Int = 10,
                      pond: String? = nil, workspace: String? = nil, question: Bool = false) -> PhoneSnapshot.Session {
        var s = PhoneSnapshot.Session(
            key: key, conductorSessionId: nil, label: "\(repo) · \(branch)", agent: "claude", state: state,
            lastActivityAt: String(format: "2026-11-09T%02d:00:00Z", hour), detail: nil, git: nil, contextPercent: nil,
            turnId: nil, message: nil, choices: nil, title: key)
        if let pond { s.pond = .init(id: pond, name: pond.capitalized) }
        s.workspaceId = workspace
        return s
    }

    private func item(_ id: String, hour: Int?, hidden: Bool = false, labels: [String] = []) -> PondItem {
        var meta = PondMeta(); meta.hidden = hidden; meta.labels = labels
        meta.lastActivityAt = hour.map { String(format: "2026-11-09T%02d:00:00Z", $0) }
        return PondItem(id: id, name: id, pond: nil, sessions: [], meta: meta)
    }

    func testNewestOrderPutsLatestFirstAndStampLessLast() {
        // The Mac sorts; newest keeps its order untouched.
        let list = [item("b", hour: 9), item("none", hour: nil), item("a", hour: 12)]
        XCTAssertEqual(PondList.ordered(list, mode: .newest).map(\.id), ["b", "none", "a"])
    }

    func testManualOrderPutsUnplacedPondsOnTopInTheMacsOrderThenSavedOrder() {
        let list = [item("a", hour: 1), item("b", hour: 2), item("new1", hour: 5), item("c", hour: 3), item("new2", hour: 8)]
        XCTAssertEqual(PondList.ordered(list, mode: .manual(["c", "gone", "a", "b"])).map(\.id), ["new1", "new2", "c", "a", "b"])
    }

    func testHiddenPondsLeaveUnlessShownAndAreCounted() {
        let list = [item("a", hour: 1), item("h", hour: 2, hidden: true)]
        let shown = PondList.visible(list, showHidden: false)
        XCTAssertEqual(shown.items.map(\.id), ["a"])
        XCTAssertEqual(shown.hiddenCount, 1)
        let all = PondList.visible(list, showHidden: true)
        XCTAssertEqual(all.items.map(\.id), ["a", "h"])
        XCTAssertEqual(all.hiddenCount, 0)
    }


    func testBuildGroupsByPondAndKeepsPondlessChatsInOther() {
        let ponds = [PhoneSnapshot.Pond(id: "shop", name: "Shop", shared: false), .init(id: "empty", name: "Empty", shared: false)]
        let built = PondList.build(sessions: [chat("a", pond: "shop"), chat("b", repo: "term"), chat("c", pond: "ghost")], ponds: ponds)
        XCTAssertEqual(built.ponds.map(\.id), ["shop", "empty"])
        XCTAssertEqual(built.item("shop")?.sessions.map(\.key), ["a"])
        XCTAssertEqual(Set(built.other.map(\.key)), ["b", "c"])
    }

    func testRowsEqualTheSentPondsInTheirOrderAndAnUnknownRefGoesToOther() {
        let ponds = [PhoneSnapshot.Pond(id: "z", name: "Z", shared: false), .init(id: "a", name: "A", shared: false)]
        let built = PondList.build(sessions: [chat("x", pond: "ghost")], ponds: ponds)
        XCTAssertEqual(built.ponds.map(\.id), ["z", "a"])
        XCTAssertNil(built.item("ghost"))
        XCTAssertEqual(built.other.map(\.key), ["x"])
    }

    func testNoRowIsEverBuiltFromALabelWhenPondsWereSent() {
        let ponds = [PhoneSnapshot.Pond(id: "p1", name: "One", shared: false)]
        let built = PondList.build(sessions: [chat("a", repo: "shop"), chat("b", repo: "docs", pond: "other-ref")], ponds: ponds)
        XCTAssertEqual(built.ponds.map(\.id), ["p1"])
        XCTAssertFalse(built.ponds.contains { $0.id.hasPrefix("name:") })
    }


    func testHomeGroupsByPondIdNotByLabel() {
        let one = PhoneSnapshot.Pond(id: "p1", name: "App", shared: false)
        let groups = Presentation.projects(
            [chat("a", repo: "ushuaia", pond: "p1"), chat("b", repo: "hong-kong", pond: "p1"), chat("c", repo: "scratch")],
            ponds: [one])
        XCTAssertEqual(groups.map(\.id).sorted(), ["other", "p1"])
        XCTAssertEqual(groups.first { $0.id == "p1" }?.sessions.count, 2)
        XCTAssertEqual(groups.first { $0.id == "p1" }?.name, "P1")
        XCTAssertEqual(groups.first { $0.id == "other" }?.name, "Other")
    }








}

final class PondCountsTests: XCTestCase {
    private func chat(_ key: String, _ state: String = "idle", duck: String? = nil, off: Bool = false, hour: Int = 10) -> PhoneSnapshot.Session {
        var s = PhoneSnapshot.Session(
            key: key, conductorSessionId: nil, label: key, agent: "claude", state: state,
            lastActivityAt: String(format: "2026-11-09T%02d:00:00Z", hour), detail: nil, git: nil, contextPercent: nil,
            turnId: nil, message: nil, choices: nil, title: key)
        s.duckId = duck
        if off { s.duckClosed = true }
        return s
    }

    func testFallbackCountsLikeTheDaemon() {
        let c = PondCounts.fallback(sessions: [
            chat("a", "working"), chat("b", "awaiting_approval"), chat("c"), chat("d", off: true), chat("e", "working", off: true),
        ])
        XCTAssertEqual(c, PondCounts(open: 3, working: 1, needsYou: 1, closed: 2, total: 5))
    }





}
