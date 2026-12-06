import Foundation
import Testing
@testable import SqueakMacCore

struct DucklingProgressTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func decode(_ json: String) -> Duckling {
        try! JSONDecoder().decode(Duckling.self, from: Data(json.utf8))
    }

    private func running(step: String? = "Comparing class dropdowns…", count: Int? = 3, lastUpdate: Date?) -> Duckling {
        Duckling(id: "t1", title: "Compare dropdowns", status: .running, startedAt: t0, currentStep: step, stepCount: count, lastUpdateAt: lastUpdate)
    }

    @Test func decodesTheHostsProgressFields() {
        let d = decode(#"{"id":"t1","kind":"agent","title":"x","status":"running","currentStep":"Read a.ts","stepCount":2,"lastUpdateAt":"2026-11-12T07:00:05.000Z"}"#)
        #expect(d.currentStep == "Read a.ts" && d.stepCount == 2 && d.lastUpdateAt != nil)
        // an older host sends none of them
        let old = decode(#"{"id":"t1","title":"x","status":"running"}"#)
        #expect(old.currentStep == nil && old.stepCount == nil && old.lastUpdateAt == nil)
    }

    @Test func onlyARunningSubagentWithAnAgeTicks() {
        #expect(DucklingProgress.ticks(running(lastUpdate: Date())))
        #expect(!DucklingProgress.ticks(running(lastUpdate: nil)), "no time from the host: nothing to keep current")
        let done = Duckling(id: "t2", title: "x", status: .done, startedAt: t0, currentStep: "Read a.ts", stepCount: 2, lastUpdateAt: Date())
        #expect(!DucklingProgress.ticks(done), "an idle row owns no timer")
    }

    @Test func rowTextIsStepCountAndAge() {
        let p = DucklingProgress.make(running(lastUpdate: t0.addingTimeInterval(-4)), now: t0)
        #expect(p?.stepText == "Comparing class dropdowns…")
        #expect(p?.countText == "3 steps")
        #expect(p?.ageText == "last update 4s ago")
        #expect(p?.isStale == false)
    }

    @Test func oneStepIsSingular() {
        #expect(DucklingProgress.make(running(count: 1, lastUpdate: t0), now: t0)?.countText == "1 step")
    }

    @Test func ageTurnsAmberExactlyAfterSixtySeconds() {
        let at60 = DucklingProgress.make(running(lastUpdate: t0.addingTimeInterval(-60)), now: t0)
        #expect(at60?.isStale == false && at60?.ageText == "last update 1m ago")
        let at61 = DucklingProgress.make(running(lastUpdate: t0.addingTimeInterval(-61)), now: t0)
        #expect(at61?.isStale == true)
    }

    @Test func ageFormats() {
        func age(_ s: TimeInterval) -> String? { DucklingProgress.make(running(lastUpdate: t0.addingTimeInterval(-s)), now: t0)?.ageText }
        #expect(age(0) == "last update 0s ago")
        #expect(age(59) == "last update 59s ago")
        #expect(age(125) == "last update 2m ago")
        #expect(age(3700) == "last update 1h ago")
        // a clock a little behind the host's is not "-3s"
        #expect(age(-3) == "last update 0s ago")
    }

    @Test func nothingForAnythingButARunningSubagentWithAStep() {
        #expect(DucklingProgress.make(Duckling(id: "a", title: "x", status: .running), now: t0) == nil)
        var done = running(lastUpdate: t0)
        done.status = .done
        #expect(DucklingProgress.make(done, now: t0) == nil)
        var shell = running(lastUpdate: t0)
        shell.kind = .shell
        #expect(DucklingProgress.make(shell, now: t0) == nil)
    }

    @Test func aStepWithoutATimeStillShowsItsStepAndNoAge() {
        let p = DucklingProgress.make(running(lastUpdate: nil), now: t0)
        #expect(p?.stepText == "Comparing class dropdowns…" && p?.ageText == nil && p?.isStale == false)
    }

    @Test func expandedStepsKeepTheirOrderAndUpdateInPlaceById() {
        func step(_ text: String) -> ActivityStep { ActivityStep(kind: "tool", text: text) }
        let first = DucklingProgress.rows(from: [step("Read a.ts"), step("Search for x")])
        #expect(first.map(\.text) == ["Read a.ts", "Search for x"])
        // the next poll appends; earlier rows keep their ids so nothing re-renders or vanishes
        let next = DucklingProgress.rows(from: [step("Read a.ts"), step("Search for x"), step("Edit b.ts")])
        #expect(next.map(\.id) == ["0", "1", "2"])
        #expect(next.prefix(2).map(\.id) == first.map(\.id) && next.prefix(2).map(\.text) == first.map(\.text))
        #expect(next.last?.isCurrent == true && first.last?.isCurrent == true && next[1].isCurrent == false)
    }
}
