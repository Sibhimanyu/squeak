import Foundation
import Testing

@testable import SqueakMacCore

// Room cards, a Task that is over (the approved mock, stills 04 and 06): one message-like row with an outcome sentence, quiet chips
// and a fold of at most four bullets; consecutive done rows of one Duck share one header; bad data never shows ("0 steps", "0:00").

private func done(
    _ id: String = "t1", duck: String = "Pip", session: String = "s-pip", started: Int64 = 1_000_000, ended: Int64? = 1_130_000,
    steps: Int = 12, pr: Int? = 99, text: String? = "The footer fits at every width.", durationMs: Int64? = nil, release: String? = nil,
    view: WorkCardExtras.Outcome? = nil
) -> WorkCard {
    let moment: WorkMoment = .result(
        pr: pr.map { WorkMoment.PR(number: $0, url: "", state: .merged) }, diffstat: nil, tests: nil,
        release: release.map { WorkMoment.Release(version: $0, url: "") }, summary: nil, shipped: nil)
    return WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-\(duck)", name: duck, sessionId: session), status: .done, stepCount: steps, startedAt: started,
        endedAt: ended, moment: moment, outcome: "Done", settled: true, outcomeText: text, durationMs: durationMs, outcomeView: view)
}

private func live(_ id: String, session: String = "s-pip", started: Int64 = 1_000_000) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Working on it", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d", name: "Pip", sessionId: session), status: .working, startedAt: started, settled: false)
}

private func row(_ c: WorkCard) -> RoomItem { .work(RoomWorkRow(card: c, at: c.startedAt)) }

private func flags(_ items: [RoomItem]) -> [Bool] {
    items.compactMap { if case .work(let w) = $0 { w.continuesGroup } else { nil } }
}

private let architecture = WorkCardExtras.Outcome(
    sentence: "Architecture review done: 5 urgent fixes, mostly money and access",
    bullets: ["Refunds round down per line", "The pay link accepts an expired token", "Admins can edit their own role", "Two more, smaller", "A fifth bullet"],
    chips: [
        WorkCardExtras.Chip(kind: .report, label: "Report", target: "reports/arch.md"),
        WorkCardExtras.Chip(kind: .pr, label: "PR #153", target: "https://github.com/x/y/pull/153"),
        WorkCardExtras.Chip(kind: .steps, label: "12 steps \u{00B7} 6m"),
    ])

@Suite("A done Task as a row")
struct RoomDoneRowTests {
    @Test func theSentenceAndChipsComeFromTheDaemonsOutcome() {
        let m = RoomDoneRow(done(view: architecture))
        #expect(m.sentence == "Architecture review done: 5 urgent fixes, mostly money and access")
        #expect(m.chips.map(\.label) == ["Report", "PR #153", "12 steps \u{00B7} 6m"])
        #expect(m.chips.map(\.kind) == [.report, .pr, .steps])
        #expect(m.report?.target == "reports/arch.md")
        #expect(m.duckName == "Pip" && m.sessionId == "s-pip" && m.at == 1_130_000)
    }

    @Test func atMostFourBulletsAndShowMoreOnlyWithSomethingToShow() {
        let m = RoomDoneRow(done(view: architecture))
        #expect(m.bullets.count == 4 && m.bullets.last == "Two more, smaller")
        #expect(m.foldable)
        // No bullets inside: no "Show more".
        let flat = RoomDoneRow(done(view: WorkCardExtras.Outcome(sentence: "Done.", bullets: [], chips: [])))
        #expect(!flat.foldable && flat.bullets.isEmpty)
        #expect(RoomDoneRow.toggleLabel(open: false) == "Show more" && RoomDoneRow.toggleLabel(open: true) == "Show less")
    }

    @Test func theReportLineIsOnlyForARowWithAReport() {
        #expect(RoomDoneRow(done(view: architecture)).report != nil)
        let noReport = WorkCardExtras.Outcome(sentence: "Fee table matches", bullets: ["One bug"], chips: [WorkCardExtras.Chip(kind: .file, label: "lib/fees.ts", target: "lib/fees.ts")])
        #expect(RoomDoneRow(done(view: noReport)).report == nil)
        #expect(RoomDoneRow.reportLine == "Full detail in the Report")
    }

    @Test func aStepsChipIsMadeWhenTheDaemonSentNone() {
        let m = RoomDoneRow(done(durationMs: 130_000))
        // No outcome view: the older card fields give the PR and the steps.
        #expect(m.sentence == "The footer fits at every width.")
        #expect(m.chips.map(\.label) == ["PR #99", "12 steps \u{00B7} 2m"])
        let noSteps = WorkCardExtras.Outcome(sentence: "Done.", bullets: [], chips: [WorkCardExtras.Chip(kind: .pr, label: "PR #7", target: "")])
        #expect(RoomDoneRow(done(view: noSteps)).chips.map(\.label) == ["PR #7", "12 steps \u{00B7} 2m"])
    }

    @Test func missingStatsAreOmitted() {
        // No PR, one step, no duration (ended the moment it began): only what is known.
        #expect(RoomDoneRow(done(ended: 1_000_000, steps: 1, pr: nil)).chips.map(\.label) == ["1 step"])
        // Never "0 steps", never "0:00", never a PR that is not there.
        #expect(RoomDoneRow(done(ended: 1_000_000, steps: 0, pr: nil)).chips.isEmpty)
        // A zero duration from the daemon is not drawn either.
        #expect(RoomDoneRow(done(steps: 0, pr: nil, durationMs: 0)).chips.isEmpty)
    }

    @Test func releaseNamesTheVersion() {
        #expect(RoomDoneRow(done(pr: nil, release: "1.8.5")).chips.map(\.label).contains("Released 1.8.5"))
    }

    @Test func durationWords() {
        #expect(RoomDoneRow.words(ms: 45_000) == "45s")
        #expect(RoomDoneRow.words(ms: 12 * 60_000 + 5_000) == "12m")
        #expect(RoomDoneRow.words(ms: 3_900_000) == "1h 5m")
        #expect(RoomDoneRow.words(ms: 7_200_000) == "2h")
    }

    @Test func withoutAnOutcomeTheTitleIsTheSentence() {
        #expect(RoomDoneRow(done(text: nil)).sentence == "Fix the footer")
    }

    @Test func consecutiveRowsOfOneDuckShareOneHeaderWhateverTheGap() {
        let a = done("a", started: 1_000_000, ended: 1_100_000)
        // Hours later, nothing between: still one header (finished work arrives in runs).
        let b = done("b", started: 1_100_000, ended: 1_100_000 + 6 * 3_600_000)
        let c = done("c", started: 1_200_000, ended: 1_100_000 + 12 * 3_600_000)
        #expect(flags(RoomWorkMessages.group([row(a), row(b), row(c)])) == [false, true, true])
        // Another Duck starts a new header.
        let other = done("d", duck: "Kit", session: "s-kit", ended: 1_110_000)
        #expect(flags(RoomWorkMessages.group([row(a), row(other)])) == [false, false])
        #expect(flags(RoomWorkMessages.group([row(a), row(other), row(done("e", ended: 1_120_000))])) == [false, false, false])
    }

    @Test func aLiveCardOrAnythingElseEndsTheRun() {
        let a = done("a", ended: 1_100_000), b = done("b", ended: 1_110_000)
        let items = RoomWorkMessages.group([row(a), row(live("x")), row(b), .day(id: "d", label: "Today"), row(done("c", ended: 1_120_000))])
        // a opens, the live card is never grouped, b opens again after it, and a day divider ends the run.
        #expect(flags(items) == [false, false, false, false])
    }

    @Test func groupingKeepsRowIdsAndIsStable() {
        let items = [row(done("a")), row(done("b", ended: 1_140_000))]
        let grouped = RoomWorkMessages.group(items)
        #expect(grouped.map(\.id) == items.map(\.id))
        #expect(RoomWorkMessages.group(grouped) == grouped)
    }

    @Test func aCardThatSettlesKeepsItsRowId() {
        var c = live("t1")
        let before = RoomItem.work(RoomWorkRow(card: c, at: 1)).id
        c = done("t1")
        #expect(RoomItem.work(RoomWorkRow(card: c, at: 1)).id == before)
    }

    @Test func noZeroStepsAndNoZeroDurationOnTheCardEither() {
        let c = done(ended: 1_000_000, steps: 0)
        #expect(WorkCardPresentation(c).meta == "Sibhi asked Pip")
        #expect(WorkCardPresentation(c).elapsedLead == nil)
        #expect(WorkCardPresentation.duration(c) == nil)
        #expect(WorkCardPresentation.duration(done(durationMs: 130_000)) == "2:10")
    }

    @Test func aDuckThatAskedItselfNamesNoAsker() {
        var c = done(steps: 3)
        c.askedBy = WorkPerson(kind: .duck, id: "d-Pip", name: "")
        #expect(WorkCardPresentation(c).meta == "3 steps")
        c.askedBy = WorkPerson(kind: .person, id: "x", name: "pip")
        #expect(WorkCardPresentation(c).meta == "3 steps")
    }

    @Test func theFixtureCarriesTheNewFields() throws {
        let url = try #require(Bundle.module.url(forResource: "work-cards", withExtension: "json", subdirectory: "room-v3"))
        let tasks = try JSONDecoder().decode([Failable<RoomTask>].self, from: Data(contentsOf: url)).compactMap(\.value)
        let merged = try #require(tasks.first { $0.id == "result-merged" }?.card)
        #expect(merged.outcomeText == "Merged and released." && merged.durationMs == 59_000)
        let m = RoomDoneRow(merged)
        #expect(m.sentence == "Merged and released.")
        // The daemon's own chips decide (this fixture sends only the steps chip); an empty outcome sentence falls back to the result.
        #expect(m.chips.map(\.label) == ["4 steps"])
        // A card from an older daemon decodes without them.
        let working = try #require(tasks.first { $0.id == "working" }?.card)
        #expect(working.outcomeText == nil && working.durationMs == nil)
    }
}
