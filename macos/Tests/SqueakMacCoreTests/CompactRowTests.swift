import XCTest
@testable import SqueakMacCore

/// The compaction row: the daemon writes one quiet `system/note` carrying `compact`; the Mac draws it as a note, and a
/// rewrite of it after its turn ended (the "after" count) reaches the finished turn.
final class CompactRowTests: XCTestCase {

    func testLateRewriteUpdatesTheFinishedTurnsStep() {
        let note = "native-2"
        var t = Log.timeline([
            Log.start(1, "t1", "/compact"),
            Log.step(2, "t1", note, .note, "Compacting…", .running, detail: ["compact": .string("running")]),
            Log.step(3, "t1", note, .note, "Compacted · was 412k tokens", .done, detail: ["compact": .string("done")]),
            Log.end(4, "t1"),
        ])
        XCTAssertEqual(t.turns[0].steps.first { $0.id == note }?.label, "Compacted · was 412k tokens")
        _ = t.apply(Log.step(5, "t1", note, .note, "Compacted · 412k → 38k tokens", .done, detail: ["compact": .string("done")]))
        XCTAssertEqual(t.turns[0].steps.first { $0.id == note }?.label, "Compacted · 412k → 38k tokens")
        XCTAssertEqual(t.turns[0].state, .ended(.done))
    }

    func testAnEndedTurnStillIgnoresOtherLateSteps() {
        var t = Log.timeline([Log.start(1, "t1", "hi"), Log.end(2, "t1")])
        _ = t.apply(Log.step(3, "t1", "x", .note, "late", .done))
        XCTAssertTrue(t.turns[0].steps.isEmpty)
        // nor a compaction rewrite for a step the turn never had
        _ = t.apply(Log.step(4, "t1", "native-9", .note, "Compacted", .done, detail: ["compact": .string("done")]))
        XCTAssertTrue(t.turns[0].steps.isEmpty)
    }
}
