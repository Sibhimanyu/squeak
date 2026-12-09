import Foundation
import Testing
@testable import SqueakMacCore

/// The Stream page (mock stream-page 01-04): what its head offers, the facts strip's words, the Ducks card's lists and the
/// Changes card's pick from the host's existing list. All of it read off the daemon's `PondStream`.
@Suite struct StreamPageTests {
    private func decode(_ json: String) throws -> PondStream {
        try JSONDecoder().decode(PondStream.self, from: Data(json.utf8))
    }

    @Test func cleanUpShowsOnlyWhenTheDaemonSaysItCan() {
        #expect(!StreamPagePlan(PondStream(id: "w", phase: .finished)).showsCleanUp)
        #expect(StreamPagePlan(PondStream(id: "w", phase: .finished, canCleanUp: true)).showsCleanUp)
        #expect(!StreamPagePlan(PondStream(id: "main", isMain: true, canCleanUp: true)).showsCleanUp)
        #expect(StreamPagePlan.cleanUpCaption == "Removes the folder, keeps the branch")
    }

    @Test func canCleanUpPhaseReasonAndMissingDecode() throws {
        let s = try decode(#"{"id":"w","phase":"finished","phaseReason":"missing","canCleanUp":true}"#)
        #expect(s.canCleanUp && s.phaseReason == .missing && s.phase == .finished)
        #expect(try decode(#"{"id":"w","phaseReason":"someday"}"#).phaseReason == .unknown)
        #expect(try decode(#"{"id":"w"}"#).phaseReason == nil && !(try decode(#"{"id":"w"}"#).canCleanUp))
        let d = try decode(#"{"id":"w","duckList":[{"id":"a","state":"working","now":"Show chat errors inline","taskId":"t1"}]}"#).duckList[0]
        #expect(d.now == "Show chat errors inline" && d.taskId == "t1")
    }

    @Test func openPRIsHiddenWithoutTheDaemonsURL() throws {
        let noURL = StreamPagePlan(PondStream(id: "w", pr: StreamPullRequest(number: 214, state: .open, checks: .running)))
        #expect(!noURL.showsOpenPR && noURL.prURL == nil)
        #expect(noURL.facts[3].value == "#214 open" && noURL.checks == .running) // the PR fact still shows
        #expect(!StreamPagePlan(PondStream(id: "w")).showsOpenPR)
        let main = try decode(#"{"id":"main","main":true,"pr":{"number":1,"state":"open","url":"https://github.com/o/r/pull/1"}}"#)
        #expect(!StreamPagePlan(main).showsOpenPR)
        let wired = try decode(#"{"id":"w","pr":{"number":3,"state":"open","checks":"none","url":"https://github.com/o/r/pull/3"}}"#)
        #expect(StreamPagePlan(wired).showsOpenPR && StreamPagePlan(wired).prURL?.absoluteString == "https://github.com/o/r/pull/3")
    }

    @Test func theFactsSayWhatTheDaemonRead() {
        let now = Date(timeIntervalSince1970: 10_000)
        let s = PondStream(id: "w", name: "chat", branch: "sibhi/chat", lastActiveAt: now.addingTimeInterval(-120), aheadOfBase: 3, behindBase: 12,
                           dirtyFiles: 4, pr: StreamPullRequest(number: 214, state: .open, checks: .running))
        let facts = StreamPagePlan(s, now: now).facts
        #expect(facts.map(\.label) == ["Branch", "Compared with main", "Uncommitted", "Pull request", "Last active"])
        #expect(facts.map(\.value) == ["sibhi/chat", "3 ahead \u{00B7} 12 behind main", "4 files", "#214 open", "2 min ago"])
        #expect(facts[2].tone == .warning)
        let main = StreamPagePlan(PondStream(id: "main", branch: "main", isMain: true, aheadOfBase: 0, behindBase: 0), now: now).facts
        #expect(main[1].label == "Compared with origin" && main[1].value == "Up to date" && main[2].value == "None" && main[3].value == "None on main")
        #expect(StreamPagePlan(PondStream(id: "w", pr: StreamPullRequest(number: 1, state: .merged))).facts[1].value == "Merged into main")
        #expect(StreamPagePlan(PondStream(id: "w")).facts[1].value == "Not read yet")
    }

}

/// The settings page's "Stream folders go to": the daemon's layout, read from what it made.
@Suite struct StreamFoldersTests {
}
