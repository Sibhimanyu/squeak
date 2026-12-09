import SqueakCore
import XCTest
@testable import SqueakUI

final class EarlierPagingTests: XCTestCase {
    func entry(_ i: Int, id: Bool = true) -> LiveTurn.HistoryEntry {
        .init(role: i % 2 == 0 ? "user" : "assistant", text: "m\(i)", at: "2026-10-24T10:\(String(format: "%02d", i % 60)):00.000Z", id: id ? "\(i * 10)" : nil)
    }
    let conductor = PhoneSnapshot.Session(
        key: "k", conductorSessionId: "c1", label: "l", agent: "claude", state: "finished", lastActivityAt: "2026-10-24T10:00:00.000Z",
        detail: nil, git: nil, contextPercent: nil, turnId: "t", message: "m", choices: nil)





    func testAnchorKeepsTheOldFirstRowOnlyWhenOlderOnesLandAndTheReaderIsAway() {
        let ids = ["h-a", "h-b", "h-c"]
        XCTAssertEqual(PrependAnchor.target(oldTop: "h-b", newTop: "h-a", ids: ids, prepended: true, following: false), "h-b")
        XCTAssertNil(PrependAnchor.target(oldTop: "h-b", newTop: "h-a", ids: ids, prepended: true, following: true))
        XCTAssertNil(PrependAnchor.target(oldTop: "h-b", newTop: "h-a", ids: ids, prepended: false, following: false), "a sliding window is not a prepend")
        XCTAssertNil(PrependAnchor.target(oldTop: "h-b", newTop: "h-b", ids: ids, prepended: true, following: false))
        XCTAssertNil(PrependAnchor.target(oldTop: "gone", newTop: "h-a", ids: ids, prepended: true, following: false))
        XCTAssertNil(PrependAnchor.target(oldTop: nil, newTop: "h-a", ids: ids, prepended: true, following: false))
        XCTAssertEqual(PrependAnchor.topID([.empty("x")]), nil)
        XCTAssertEqual(PrependAnchor.topID([.worked(id: "w", steps: 1)]), "w")
    }

    /* ---------- merging ---------- */

    func testLivePushMergesOverTheTailAndKeepsOlderPages() {
        var state = ChatHistoryState(entries: (1...8).map { entry($0) })
        state.prepend(HistoryPage(key: "k", before: "10", entries: (-3...0).map { entry($0) }, nextBefore: "-30", complete: false))
        XCTAssertEqual(state.entries.map(\.text), ["m-3", "m-2", "m-1", "m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8"])
        // The newest eight slide by two: the older pages and the overlap stay once.
        state.mergeLatest((3...10).map { entry($0) })
        XCTAssertEqual(state.entries.map(\.text), ["m-3", "m-2", "m-1", "m0", "m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10"])
        XCTAssertEqual(state.nextBefore, "-30")
        XCTAssertFalse(state.complete)
    }


    func testMergeDedupesByIdElseByRoleTimeAndText() {
        var state = ChatHistoryState(entries: [entry(1, id: false), entry(2, id: false)])
        state.mergeLatest([entry(2, id: true), entry(3, id: true)])
        XCTAssertEqual(state.entries.map(\.text), ["m1", "m2", "m3"], "an entry the older Mac sent without an id still matches")
        let page = HistoryPage(key: "k", before: nil, entries: [entry(0), entry(1)], nextBefore: nil, complete: true)
        state.prepend(page)
        XCTAssertEqual(state.entries.map(\.text), ["m0", "m1", "m2", "m3"])
        XCTAssertTrue(state.complete)
        XCTAssertEqual(state.cursor, nil)
    }


    func testTrimMovesTheCursorToTheOldestKept() {
        var state = ChatHistoryState(entries: (1...10).map { entry($0) }, nextBefore: nil, complete: true)
        state.trimTo(4)
        XCTAssertEqual(state.entries.map(\.text), ["m7", "m8", "m9", "m10"])
        XCTAssertEqual(state.nextBefore, "70")
        XCTAssertFalse(state.complete)
    }

    func testOverlayPutsALivePushOverHeldPagesWithoutKeepingEither() {
        let held = (1...6).map { entry($0) }
        XCTAssertEqual(ChatHistoryState.overlay(held, nil), held)
        XCTAssertEqual(ChatHistoryState.overlay(held, []), held)
        XCTAssertEqual(ChatHistoryState.overlay(nil, [entry(1)]), [entry(1)])
        XCTAssertEqual(ChatHistoryState.overlay(held, [entry(5), entry(6), entry(7)])?.map(\.text), ["m1", "m2", "m3", "m4", "m5", "m6", "m7"])
    }

}

final class CatchUpPagingTests: XCTestCase {
    func entries(_ r: ClosedRange<Int>) -> [LiveTurn.HistoryEntry] {
        r.map { .init(role: "user", text: "m\($0)", at: ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_800_000_000 + Double($0) * 60)), id: "\($0)") }
    }
    func session() -> PhoneSnapshot.Session {
        PhoneSnapshot.Session(key: "k", conductorSessionId: "c1", label: "l", agent: "claude", state: "idle",
                              lastActivityAt: "", detail: nil, git: nil, contextPercent: nil, turnId: nil, message: nil, choices: nil)
    }
    func holed() -> ChatHistoryState {
        var state = ChatHistoryState(entries: entries(1...8))
        state.mergeLatest(entries(30...37))
        return state
    }

    func testAHoleIsCaughtUpOnlyWhereThePhoneCanAskAndNothingIsRunning() {
        XCTAssertNotNil(holed().gap)
        XCTAssertTrue(EarlierPaging.shouldCatchUp(available: true, state: holed(), running: false))
        XCTAssertFalse(EarlierPaging.shouldCatchUp(available: false, state: holed(), running: false))
        XCTAssertFalse(EarlierPaging.shouldCatchUp(available: true, state: holed(), running: true))
        XCTAssertFalse(EarlierPaging.shouldCatchUp(available: true, state: ChatHistoryState(entries: entries(1...8)), running: false))
        XCTAssertFalse(EarlierPaging.shouldCatchUp(available: true, state: nil, running: false))
    }



    func testCatchUpWalksTheGapToAJoin() {
        var state = holed()
        var asked: [String] = []
        // What the app does: ask `gap.before`, fill, until the gap is closed.
        let pages: [String: HistoryPage] = [
            "30": HistoryPage(key: "k", before: "30", entries: entries(18...29), nextBefore: "18", complete: false),
            "18": HistoryPage(key: "k", before: "18", entries: entries(6...17), nextBefore: "6", complete: false),
        ]
        for _ in 0..<EarlierPaging.catchUpPages {
            guard let gap = state.gap else { break }
            asked.append(gap.before)
            state.fill(pages[gap.before]!)
        }
        XCTAssertEqual(asked, ["30", "18"])
        XCTAssertNil(state.gap)
        XCTAssertEqual(state.entries.map(\.id), (1...37).map { "\($0)" })
    }
}

final class RowWindowTests: XCTestCase {
    private struct R: Identifiable { let id: String }
    private func rows(_ n: Int, _ prefix: String = "r") -> [R] { (0..<n).map { R(id: "\(prefix)\($0)") } }
    private let first = RowWindow.initial
    private let batch = RowWindow.batch


    func testLongChatOpensOnItsNewestRows() {
        var w = RowWindow()
        let r = rows(200)
        XCTAssertEqual(w.slice(r).first?.id, "r\(200 - first)", "before placing, the same rows place picks")
        w.place(r)
        XCTAssertEqual(w.slice(r).first?.id, "r\(200 - first)")
        XCTAssertEqual(w.hidden(r), 200 - first)
    }



    func testOlderRowsPrependedStayHiddenUntilGrown() {
        var w = RowWindow()
        w.place(rows(40))
        let longer = rows(30, "old") + rows(40)
        XCTAssertEqual(w.slice(longer).count, first)
        XCTAssertEqual(w.hidden(longer), 70 - first)
        XCTAssertTrue(w.grow(longer))
        XCTAssertEqual(w.slice(longer).count, first + batch)
    }


}
