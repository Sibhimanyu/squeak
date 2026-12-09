import XCTest
@testable import SqueakCore

/// A phone away while more than the live push carries happened holds a history with a hole in it.
final class HistoryGapTests: XCTestCase {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    func iso(_ n: Int) -> String {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: t0.addingTimeInterval(Double(n) * 60))
    }
    /// Message `n` of the chat: ids and times rise together, users on even numbers.
    func m(_ n: Int) -> LiveTurn.HistoryEntry {
        .init(role: n % 2 == 0 ? "user" : "assistant", text: "m\(n)", at: iso(n), id: "\(n)")
    }
    func run(_ r: ClosedRange<Int>) -> [LiveTurn.HistoryEntry] { r.map(m) }
    func page(_ r: ClosedRange<Int>, before: Int, complete: Bool = false) -> HistoryPage {
        HistoryPage(key: "k", before: "\(before)", entries: run(r), nextBefore: complete ? nil : "\(r.lowerBound)", complete: complete)
    }

    func testAPushThatOverlapsWhatWasHeldLeavesNoGap() {
        var state = ChatHistoryState(entries: run(1...8))
        state.mergeLatest(run(5...12))
        XCTAssertNil(state.gap)
        XCTAssertEqual(state.entries.map(\.id), (1...12).map { "\($0)" })
    }

    func testAPushThatDoesNotReachBackLeavesAGapAtItsEdge() {
        var state = ChatHistoryState(entries: run(1...8))
        state.mergeLatest(run(21...28))
        XCTAssertEqual(state.gap, ChatHistoryState.Gap(above: "21", before: "21"))
        XCTAssertEqual(state.entries.count, 16)
    }

    func testAPushThatFollowsOnWithoutAHoleClosesAfterOnePage() {
        // No overlap, yet nothing missing in between: the first page closes it without adding anything.
        var state = ChatHistoryState(entries: run(1...8))
        state.mergeLatest(run(9...16))
        XCTAssertNotNil(state.gap)
        XCTAssertTrue(state.fill(page(1...8, before: 9)))
        XCTAssertNil(state.gap)
        XCTAssertEqual(state.entries.map(\.id), (1...16).map { "\($0)" })
    }



    func testReachingTheStartOfTheChatClosesTheGap() {
        var state = ChatHistoryState(entries: [m(30)])
        state.mergeLatest(run(40...47))
        XCTAssertTrue(state.fill(page(31...39, before: 40, complete: true)))
        XCTAssertNil(state.gap)
    }

    func testAnEmptyPageClosesTheGapSoItIsNotAskedForever() {
        var state = ChatHistoryState(entries: run(1...8))
        state.mergeLatest(run(21...28))
        XCTAssertTrue(state.fill(HistoryPage(key: "k", before: "21", entries: [], nextBefore: nil, complete: false)))
        XCTAssertNil(state.gap)
    }





    func testTrimmingAwayEverythingBelowTheHoleDropsIt() {
        var state = ChatHistoryState(entries: run(1...8))
        state.mergeLatest(run(21...28))
        state.trimTo(8)
        XCTAssertNil(state.gap)
    }

}
