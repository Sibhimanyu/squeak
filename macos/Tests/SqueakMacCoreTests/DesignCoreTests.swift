import Foundation
import Testing
@testable import SqueakMacCore

private let decision = [
    "```", "DEBUG REPORT", "A) this line is inside a code block and must be ignored", "```", "",
    "**D1 — Arm device control on the farm?** (reply with a letter)", "",
    "The dashboard can't operate anything until `allow_control` is flipped to true on the add-on.", "",
    "Recommendation: A, because you have asked twice for working light control.", "",
    "**A) Arm it now (recommended).** Completeness: 10/10. I set `allow_control: true`, restart the add-on.", "",
    "**B) Arm it, but only after you are physically near the hardware.** Completeness: 8/10. Same change, later.", "",
    "**C) Leave it off.** Completeness: 3/10. The dashboard now says plainly that control is switched off.", "",
    "Net: the code is ready and the failure mode is now honest.",
].joined(separator: "\n")

@Suite("Choices")
struct ChoicesTests {
    @Test func realDecisionMessage() {
        let p = Choices.parseFull(decision)
        #expect(p?.question == "D1 — Arm device control on the farm?")
        #expect(p?.options == [
            Choice(letter: "A", label: "Arm it now"),
            Choice(letter: "B", label: "Arm it, but only after you are physically near the hardware"),
            Choice(letter: "C", label: "Leave it off"),
        ])
        #expect(p?.recommended == "A")
    }

    @Test func ordinaryFinishMessages() {
        #expect(Choices.parse("Done. All tests pass and the branch is pushed.").isEmpty)
        #expect(Choices.parse("1. Ran the tests\n2. Fixed the import\n").isEmpty)
        #expect(Choices.parse("").isEmpty)
        #expect(Choices.parseFull(nil) == nil)
    }

    @Test func needsTwoStartingAtA() {
        #expect(Choices.parse("A) The only option").isEmpty)
        #expect(Choices.parse("B) Second\nC) Third").isEmpty)
    }

    @Test func twoBlocksAreAmbiguous() {
        #expect(Choices.parse("D1?\nA) one\nB) two\n\nD2?\nA) three\nB) four").isEmpty)
    }

    @Test func recommendationMustBeOffered() {
        #expect(Choices.parseFull("Recommendation: D\nA) one\nB) two")?.recommended == nil)
    }
}

@Suite("SessionGrouping")
struct SessionGroupingTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func s(_ id: String, _ st: SessionState, ago: TimeInterval?, alive: Bool? = nil) -> HostSession {
        HostSession(key: SessionKey(provider: "t", hostSessionId: id), title: id, state: st,
                    lastActivityAt: ago.map { now.addingTimeInterval(-$0) }, alive: alive)
    }

    @Test func rowsAreNewestFirstEvenWhenAnOlderOneIsWaiting() {
        let list = [s("older-blocked", .blocked, ago: 600), s("newer-blocked", .blocked, ago: 5),
                    s("w-old", .working, ago: 900), s("w-new", .working, ago: 3)]
        #expect(list.sorted(by: HomeProjects.before).map(\.title) == ["w-new", "newer-blocked", "older-blocked", "w-old"])
        // Search lists the newest chat first among equal matches.
        let hits = SearchIndex(sessions: [s("fix a", .idle, ago: 900), s("fix b", .idle, ago: 5)], messages: [:]).search("fix")
        #expect(hits.map(\.key.hostSessionId) == ["fix b", "fix a"])
    }

    @Test func staleFinishesFallToIdleAndAreEarlier() {
        let old = s("old", .finished, ago: 86400 * 3)
        #expect(SessionGrouping.kind(of: old, now: now) == .idle)
        #expect(SessionGrouping.isEarlier(old, now: now))
        #expect(!SessionGrouping.isEarlier(s("i", .idle, ago: 600), now: now))
        #expect(!SessionGrouping.isEarlier(s("w", .working, ago: 1), now: now))
    }
}

@Suite("Answer cards and live phrases")
struct AnswerCardTests {
    @Test func splitsTitleDescriptionAndRecommendation() {
        let text = "Found it.\n\nHow should failures be retried?\n\nA. Retry automatically — Up to 3 attempts. (Recommended)\nB. **Let the customer retry** — Show an error.\n\nBoth are safe."
        let l = ChoiceLayout.make(text)
        #expect(l?.question == "How should failures be retried?")
        #expect(l?.before == "Found it.")
        #expect(l?.after == "Both are safe.")
        #expect(l?.cards.map(\.title) == ["Retry automatically", "Let the customer retry"])
        #expect(l?.cards.map(\.detail) == ["Up to 3 attempts.", "Show an error."])
        #expect(l?.cards.map(\.isRecommended) == [true, false])
    }

    @Test func noOptionsNoLayout() {
        #expect(ChoiceLayout.make("Just prose, no options.") == nil)
    }
}

@Suite struct RowLineTests {
    @Test func liveStepIsLowercaseAndNeverInvented() {
        #expect(ActivityPhrase.rowLine([]) == nil)
        #expect(ActivityPhrase.rowLine([ActivityStep(kind: "tool", text: "Run npm test -- x")]) == "running tests")
        #expect(ActivityPhrase.rowLine([ActivityStep(kind: "tool", text: "Mystery tool")]) == nil)
        let edits = [ActivityStep(kind: "tool", text: "Edit a.ts"), ActivityStep(kind: "tool", text: "Edit b.ts")]
        #expect(ActivityPhrase.rowLine(edits) == "editing 2 files")
    }

    private static let choiceLiveText = "The question about hidden windows is still open:\n\nWhich way should we go?\nA) Green edge on windows the class can see, plus \"Class sees this\" / \"Only you\" labels where you choose (recommended)\nB) Your idea: hidden windows go semi-transparent\nC) Just the clearer labels on the speaker view, no edge\nD) Let's talk it through more first"

    @Test func choiceLiveFourOptionsWithRecommended() {
        let l = ChoiceLayout.make(Self.choiceLiveText)
        #expect(l?.cards.count == 4)
        #expect(l?.cards.first?.isRecommended == true)
    }

}
