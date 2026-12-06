import XCTest
@testable import SqueakMacCore

/// The zoomed Duck's transcript: runs, compact steps, folds, result lines and steer captions, as pure decisions.
final class DuckTranscriptTests: XCTestCase {
    private func chat(_ events: [TimelineEvent]) -> [TimelineTurn] { Log.timeline(events).turns }
    private func edit(_ path: String) -> ToolDetail {
        .diff(path: path, lines: InlineDiff.parse("@@ -1,2 +1,3 @@\n a\n-b\n+c\n+d"))
    }

    func testTheFirstMessageOfARunCarriesTheMarkAndAPersonsMessageStartsANewRun() {
        let turns = chat([
            Log.start(1, "t1", "go"),
            Log.reply(2, "t1", "native-2", "one"), Log.step(3, "t1", "tu1", .tool, "Run ls", .done), Log.reply(4, "t1", "native-4", "two"),
            Log.end(5, "t1", reply: "native-4"),
            Log.start(6, "t6", "again"),
            Log.reply(7, "t6", "native-7", "three"),
        ])
        let plan = DuckTranscript.plan(turns: turns)
        let flags = plan[turns[0].id]?.rows.compactMap { row -> String? in
            if case .reply(let id, let first) = row { return "\(id):\(first)" }
            return nil
        }
        XCTAssertEqual(flags, ["native-2:true", "native-4:false"])
        XCTAssertEqual(plan[turns[1].id]?.rows.first, .reply(id: "native-7", first: true))
    }

    func testAnAutoTurnContinuesTheRunAndTheStreamedTextIsMarkedOnlyWhenItStartsOne() {
        var turns = chat([Log.start(1, "t1", "go"), Log.reply(2, "t1", "native-2", "one"), Log.end(3, "t1", reply: "native-2")])
        var next = chat([Log.start(1, "t9", "x")])[0]
        next.auto = true
        turns.append(next)
        XCTAssertFalse(DuckTranscript.plan(turns: turns)[turns[1].id]!.streamFirst, "same run: no second name")
        let fresh = chat([Log.start(1, "t1", "go"), Log.step(2, "t1", "tu1")])
        XCTAssertTrue(DuckTranscript.plan(turns: fresh)[fresh[0].id]!.streamFirst)
    }

    func testASteerEndsTheRunAndReadsAsACaption() {
        let turns = chat([
            Log.start(1, "t1", "go"), Log.reply(2, "t1", "native-2", "one"),
            Log.step(3, "t1", "steer-3", .steer, "also this", .done, detail: ["text": .string("also this")]),
            Log.reply(4, "t1", "native-4", "two"),
        ])
        let rows = DuckTranscript.plan(turns: turns, timeText: { _ in "9:34" })[turns[0].id]!.rows
        guard case .steer(_, let caption, let text, _) = rows[1] else { return XCTFail("\(rows)") }
        XCTAssertEqual(caption, "You · 9:34 · steer")
        XCTAssertEqual(text, "also this")
        XCTAssertEqual(rows[2], .reply(id: "native-4", first: true))
        XCTAssertEqual(DuckTranscript.steerCaption(name: "Sibhi", time: "9:34"), "Sibhi · 9:34 · steer")
        XCTAssertEqual(DuckTranscript.steerCaption(name: "Asha", time: ""), "Asha · steer")
    }

    func testRowIdsStayPutWhileATurnStreamsAndWhenItEnds() {
        var t = Log.timeline([Log.start(1, "t1", "go"), Log.step(2, "t1", "tu1", .tool, "Run ls", .done), Log.reply(3, "t1", "native-3", "hi")])
        func ids() -> [String] { DuckTranscript.plan(turns: t.turns)[t.turns[0].id]!.rows.map(\.id) }
        let before = ids()
        t.apply(Log.step(4, "t1", "tu2", .tool, "Run pwd", .running))
        let grown = ids()
        XCTAssertEqual(Array(grown.prefix(before.count)), before, "append only")
        t.apply(Log.step(5, "t1", "tu2", .tool, "Run pwd", .done))
        t.apply(Log.reply(6, "t1", "native-6", "done"))
        t.apply(Log.end(7, "t1", reply: "native-6"))
        XCTAssertEqual(Array(ids().prefix(grown.count)), grown, "ending the turn re-keys nothing")
    }

    func testQuietStepsFoldAndKeepTheirIdWhileTheRunGrows() {
        var t = Log.timeline([Log.start(1, "t1", "go"), Log.step(2, "t1", "r1", .tool, "Read a.swift", .done)])
        func items() -> [DuckTranscript.Item] {
            guard case .steps(_, let items) = DuckTranscript.plan(turns: t.turns)[t.turns[0].id]!.rows[0] else { return [] }
            return items
        }
        XCTAssertEqual(items().map(\.id), ["r1"])
        t.apply(Log.step(3, "t1", "r2", .tool, "Read b.swift", .done))
        t.apply(Log.step(4, "t1", "s1", .tool, "Search for \"x\"", .done))
        XCTAssertEqual(items().map(\.id), ["fold-r1"])
        if case .fold(_, let summary, let lines) = items()[0] {
            XCTAssertEqual(summary, "Read 2 files · 1 search")
            XCTAssertEqual(lines.map(\.id), ["r1", "r2", "s1"], "steps never vanish")
        } else { XCTFail() }
        t.apply(Log.step(5, "t1", "e1", .tool, "Edit A.swift", .done))
        XCTAssertEqual(items().map(\.id), ["fold-r1", "e1"])
    }

    func testAnEditShowsItsFileNameAndABoundedDiff() {
        let step = Log.timeline([Log.start(1, "t1", "go"), Log.step(2, "t1", "e1", .tool, "Edit /x/y/ReportSheetFooter.swift", .done)]).turns[0].steps[0]
        let line = DuckTranscript.line(step, detail: edit("/x/y/ReportSheetFooter.swift"))
        XCTAssertEqual(line.preview.target, "ReportSheetFooter.swift")
        XCTAssertEqual(line.diff?.fileName, "ReportSheetFooter.swift")
        XCTAssertEqual(line.diff?.added, 2)
        XCTAssertEqual(line.diff?.removed, 1)
        let long = (1...20).map { "+l\($0)" }.joined(separator: "\n")
        let box = DuckTranscript.diffBox(path: "a", lines: InlineDiff.parse("@@ -0,0 +1,20 @@\n" + long))
        XCTAssertEqual(box.lines.count, DuckTranscript.diffRows)
        XCTAssertEqual(box.hidden, 14)
    }

    func testResultLines() {
        let swiftTest = DuckTranscript.result(command: "swift test --filter ReportSheetTests",
                                              tail: ["Test Suite 'All tests' passed", "\t Executed 6 tests, with 0 failures (0 unexpected) in 0.1 seconds"], succeeded: true)
        XCTAssertEqual(swiftTest?.text, "6 passed, 0 failed · ReportSheetTests")
        XCTAssertEqual(swiftTest?.lead, "6 passed")
        XCTAssertEqual(swiftTest?.ok, true)
        let failing = DuckTranscript.result(command: "swift test", tail: ["Executed 8 tests, with 2 failures"], succeeded: false)
        XCTAssertEqual(failing?.lead, "2 failed")
        XCTAssertEqual(failing?.rest, ", 6 passed")
        XCTAssertEqual(failing?.ok, false)
        XCTAssertEqual(DuckTranscript.result(command: "npm test", tail: ["Tests  1 failed | 6 passed (7)"], succeeded: false)?.lead, "1 failed")
        XCTAssertEqual(DuckTranscript.result(command: "pytest", tail: ["6 passed in 0.2s"], succeeded: true)?.text, "6 passed, 0 failed")
        XCTAssertNil(DuckTranscript.result(command: "ls", tail: ["a", "b"], succeeded: true), "a command that worked has no result line")
        XCTAssertEqual(DuckTranscript.result(command: "make", tail: ["cc", "error: boom"], succeeded: false)?.lead, "error: boom")
    }

    func testTheSameRowsDrawTheSameRunsFromEitherSource() {
        let turns = chat([
            Log.start(1, "t1", "go"), Log.step(2, "t1", "e1", .tool, "Edit A.swift", .done), Log.reply(3, "t1", "native-3", "ok"),
            Log.step(4, "t1", "steer-4", .steer, "more", .done, detail: ["text": .string("more")]), Log.reply(5, "t1", "native-5", "done"),
        ])
        let details = ["e1": edit("A.swift")]
        let live = DuckTranscript.plan(turns: turns, details: details)
        let source = ZoomTranscriptSource.readOnly(ZoomTranscriptRows(turns: turns, details: details))
        guard case .readOnly(let held) = source else { return XCTFail() }
        XCTAssertEqual(DuckTranscript.plan(held), live)
        XCTAssertTrue(source.isReadOnly)
        XCTAssertFalse(ZoomTranscriptSource.live(sessionKey: "k").isReadOnly)
    }

    func testClockFormatsInTheReadersStyle() {
        let text = DuckTranscript.clock(Date(timeIntervalSince1970: 0), locale: Locale(identifier: "en_US"), timeZone: TimeZone(identifier: "UTC")!)
        XCTAssertEqual(text.replacingOccurrences(of: "\u{202F}", with: " "), "12:00 AM")
        XCTAssertEqual(DuckTranscript.clock(nil), "")
    }

    func testAFinishedStepReadsInThePastTenseAndARunningOneDoesNot() {
        let edit = ToolCallLabel.preview("Edit File.swift"), run = ToolCallLabel.preview("Run swift test"), read = ToolCallLabel.preview("Read A.swift")
        XCTAssertEqual(DuckTranscript.shownVerb(edit, running: false), "Edited")
        XCTAssertEqual(DuckTranscript.shownVerb(run, running: false), "Ran")
        XCTAssertEqual(DuckTranscript.shownVerb(read, running: false), "Read")
        XCTAssertEqual(DuckTranscript.shownVerb(edit, running: true), "Edit")
        XCTAssertEqual(DuckTranscript.shownVerb(run, running: true), "Run")
    }

    func testTheOpeningPromptThatIsTheCardTitleIsHidden() {
        XCTAssertTrue(DuckTranscript.hidesPrompt("Fix the footer cutoff in the report sheet", title: "Fix the footer cutoff in the report sheet"))
        XCTAssertTrue(DuckTranscript.hidesPrompt("  fix the footer\ncutoff in the report sheet ", title: "Fix the footer cutoff in the report sheet"))
        XCTAssertFalse(DuckTranscript.hidesPrompt("also check the two-line case", title: "Fix the footer cutoff in the report sheet"))
        XCTAssertFalse(DuckTranscript.hidesPrompt("anything", title: nil))
        XCTAssertFalse(DuckTranscript.hidesPrompt("", title: ""))
    }
}
