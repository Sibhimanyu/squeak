import Foundation
import Testing

@testable import SqueakMacCore

// Phase B1: finished work reads like chat. A settled card is a Duck message (outcome words, quiet chip row), a run of one Duck's
// settled cards shares one header by the chat's own grouping rule, and bad data never shows ("0 steps", "Done in 0:00").

private func done(
    _ id: String = "t1", duck: String = "Pip", session: String = "s-pip", started: Int64 = 1_000_000, ended: Int64? = 1_130_000,
    steps: Int = 12, pr: Int? = 99, text: String? = "The footer fits at every width.", durationMs: Int64? = nil, release: String? = nil
) -> WorkCard {
    let moment: WorkMoment = .result(
        pr: pr.map { WorkMoment.PR(number: $0, url: "", state: .merged) }, diffstat: nil, tests: nil,
        release: release.map { WorkMoment.Release(version: $0, url: "") }, summary: nil, shipped: nil)
    return WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-\(duck)", name: duck, sessionId: session), status: .done, stepCount: steps, startedAt: started,
        endedAt: ended, moment: moment, outcome: "Done", settled: true, outcomeText: text, durationMs: durationMs)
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

@Suite("Settled work as a Duck message")
struct SettledWorkMessageTests {
    @Test func bodyIsTheOutcomeAndChipsAreTheKnownStats() {
        let m = SettledWorkMessage(done(durationMs: 130_000))
        #expect(m.body == "The footer fits at every width.")
        #expect(m.chips == ["Done", "PR #99", "12 steps", "2m"])
        #expect(m.duckName == "Pip" && m.sessionId == "s-pip")
        #expect(m.at == 1_130_000)
    }

    @Test func missingStatsAreOmitted() {
        // No PR, one step, no duration (ended the moment it began): only what is known.
        let m = SettledWorkMessage(done(ended: 1_000_000, steps: 1, pr: nil))
        #expect(m.chips == ["Done", "1 step"])
        // Never "0 steps", never "0:00", never a PR that is not there.
        let none = SettledWorkMessage(done(ended: 1_000_000, steps: 0, pr: nil))
        #expect(none.chips == ["Done"])
        // A zero duration from the daemon is not drawn either.
        #expect(SettledWorkMessage(done(steps: 0, pr: nil, durationMs: 0)).chips == ["Done"])
    }

    @Test func releaseNamesTheVersion() {
        #expect(SettledWorkMessage(done(pr: nil, release: "1.8.5")).chips.contains("Released 1.8.5"))
    }

    @Test func durationWords() {
        #expect(SettledWorkMessage.words(ms: 45_000) == "45s")
        #expect(SettledWorkMessage.words(ms: 12 * 60_000 + 5_000) == "12m")
        #expect(SettledWorkMessage.words(ms: 3_900_000) == "1h 5m")
        #expect(SettledWorkMessage.words(ms: 7_200_000) == "2h")
    }

    @Test func withoutOutcomeTheTitleIsTheBody() {
        #expect(SettledWorkMessage(done(text: nil)).body == "Fix the footer")
    }

    @Test func consecutiveCardsOfOneDuckShareOneHeader() {
        let a = done("a", started: 1_000_000, ended: 1_100_000)
        let b = done("b", started: 1_100_000, ended: 1_200_000)
        let c = done("c", started: 1_200_000, ended: 1_300_000)
        #expect(flags(RoomWorkMessages.group([row(a), row(b), row(c)])) == [false, true, true])
    }

    @Test func theChatsOwnRuleSplitsTheRun() {
        let a = done("a", ended: 1_100_000)
        // Exactly five minutes later still groups; one millisecond more starts a new group.
        let edge = done("b", ended: 1_100_000 + RoomMessages.groupGap)
        let past = done("c", ended: 1_100_000 + 2 * RoomMessages.groupGap + 1)
        #expect(flags(RoomWorkMessages.group([row(a), row(edge), row(past)])) == [false, true, false])
        // Another Duck starts a new group.
        let other = done("d", duck: "Kit", session: "s-kit", ended: 1_110_000)
        #expect(flags(RoomWorkMessages.group([row(a), row(other)])) == [false, false])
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
        let m = SettledWorkMessage(merged)
        #expect(m.body == "Merged and released." && m.chips == ["Done", "PR #214", "4 steps", "59s"])
        // A card from an older daemon decodes without them.
        let working = try #require(tasks.first { $0.id == "working" }?.card)
        #expect(working.outcomeText == nil && working.durationMs == nil)
    }
}
