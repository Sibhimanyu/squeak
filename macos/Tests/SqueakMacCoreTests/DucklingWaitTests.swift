import Foundation
import Testing
@testable import SqueakMacCore

/// Slice 23.7: a Duck's own timer (`sleep 600`) is a wait, not a Duckling; the composer names the Duck, not the agent.
struct DucklingWaitTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private let utc = TimeZone(identifier: "UTC")!
    private let us = Locale(identifier: "en_US")

    private func set(_ json: String) -> DucklingSet {
        try! JSONDecoder().decode(DucklingSet.self, from: Data(json.utf8))
    }

    private let waitJSON = #"{"running":0,"items":[{"id":"w1","kind":"shell","title":"Wait","status":"running","startedAt":"2026-11-30T15:30:00.000Z","wait":{"until":"2026-11-30T15:40:00.000Z"}}]}"#

    @Test func decodesTheWaitAndNeverCountsItAsADuckling() {
        let s = set(waitJSON)
        #expect(s.items[0].isWait)
        #expect(s.running == 0)
        #expect(s.activeWaits.map(\.id) == ["w1"])
        // no chip, no "N ducklings working" bar text
        #expect(s.barItems(now: t0).isEmpty)
        #expect(DucklingWords.barText(s) == nil)
        // an older daemon's list has no wait and keeps working as before
        let old = set(#"{"items":[{"id":"a","kind":"shell","title":"x","status":"running"}]}"#)
        #expect(old.running == 1 && old.activeWaits.isEmpty)
    }

    @Test func aMissingRunningCountStillSkipsTheWait() {
        let s = set(#"{"items":[{"id":"w1","kind":"shell","title":"Wait","status":"running","wait":{"until":"2026-11-30T15:40:00.000Z"}},{"id":"b","kind":"agent","title":"Review","status":"running"}]}"#)
        #expect(s.running == 1)
    }

    @Test func aTimerOnlyTaskReadsWaitingUntilCancel() {
        let until = set(waitJSON).items[0].waitUntil!
        #expect(DucklingWords.waitText(until: until, timeZone: utc, locale: us) == "Waiting until 3:40\u{202F}PM")
        #expect(DucklingWords.waitLine(until: until, timeZone: utc, locale: us) == "Waiting until 3:40\u{202F}PM · Cancel")
        // the person's own zone
        let ist = TimeZone(identifier: "Asia/Kolkata")!
        #expect(DucklingWords.waitText(until: until, timeZone: ist, locale: us) == "Waiting until 9:10\u{202F}PM")
    }

    @Test func aWaitGetsNoProgressRow() {
        let wait = set(waitJSON).items[0]
        #expect(DucklingProgress.make(wait, now: t0) == nil)
        var agentWait = wait
        agentWait.kind = .agent; agentWait.currentStep = "Reading"
        #expect(DucklingProgress.make(agentWait, now: t0) == nil)
    }

    @Test func theComposerNamesTheDuckNeverTheAgent() {
        let idle = ComposerPrompt.placeholder(agent: "Claude", workspace: nil, phase: .idle, duck: "Roti")
        #expect(idle == "Tell Roti what to do next")
        let waiting = ComposerPrompt.placeholder(agent: "Claude", workspace: nil, phase: .working, waitingOnDuckling: true, duck: "Roti")
        #expect(waiting == "Message Roti — reads it when the Duckling reports back")
        for phase in [ComposerPhase.idle, .working, .approval, .plan, .question] {
            for agent in ["Claude", "Codex"] {
                for waitingOn in [false, true] {
                    let text = ComposerPrompt.placeholder(agent: agent, workspace: nil, phase: phase, waitingOnDuckling: waitingOn, duck: "Roti")
                    #expect(!text.contains("Claude") && !text.contains("Codex"), "\(phase) \(agent): \(text)")
                }
            }
        }
    }

    @Test func aChatWithNoDuckNameKeepsTheCurrentWording() {
        #expect(ComposerPrompt.placeholder(agent: "Claude", workspace: nil, phase: .idle) == "Tell Claude what to do next")
        #expect(ComposerPrompt.placeholder(agent: "Codex", workspace: nil, phase: .idle, duck: "  ") == "Tell Codex what to do next")
        #expect(ComposerPrompt.placeholder(agent: "Claude", workspace: nil, phase: .working, waitingOnDuckling: true)
            == "Message — Claude reads it when the duckling reports back")
    }

    @Test func theCallersPassTheDucksName() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let detail = try String(contentsOf: root.appendingPathComponent("Sources/SqueakMac/SessionDetailView.swift"), encoding: .utf8)
        #expect(detail.contains("duck: session.duckId == nil ? nil : model.composerDuckName(session)"))
        let activity = try String(contentsOf: root.appendingPathComponent("Sources/SqueakMacCore/Policy/ClaudeActivity.swift"), encoding: .utf8)
        #expect(activity.contains("waitingOnDuckling: session.turnOpen == true, duck: duck"))
    }
}
