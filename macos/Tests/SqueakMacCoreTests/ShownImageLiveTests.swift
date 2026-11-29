import Foundation
import Testing
@testable import SqueakMacCore

/// Squeak's show_image card draws while the turn runs, not only once the chat is reread (owner, 2026-11-29: a Duck
/// showed six mockups and only plain "Show image" rows appeared).
struct ShownImageLiveTests {
    @Test func aLiveShowImageStepCarriesItsCard() throws {
        var t = TurnTimeline()
        t.load([
            TimelineEvent(seq: 1, body: .turnStarted(turnId: "t1", promptMessageId: "native-1", clientNonce: nil, text: "show me", author: nil, queuedId: nil, auto: false)),
            TimelineEvent(seq: 2, body: .step(TimelineStepEvent(
                turnId: "t1", stepId: "squeak-2", kind: .tool, label: "Show image m1.png",
                detail: ["image": .string("/tmp/m1.png"), "caption": .string("The new editor")], status: .done))),
        ])
        let turn = try #require(t.turns.first)
        let step = try #require(TimelineSteps.activity(of: turn, now: Date()).first { $0.toolId == "squeak-2" })
        #expect(step.detail == .image(path: "/tmp/m1.png", caption: "The new editor", card: true))
    }

    @Test func aPlainToolStepHasNoPicture() throws {
        var t = TurnTimeline()
        t.load([
            TimelineEvent(seq: 1, body: .turnStarted(turnId: "t1", promptMessageId: "native-1", clientNonce: nil, text: "x", author: nil, queuedId: nil, auto: false)),
            TimelineEvent(seq: 2, body: .step(TimelineStepEvent(turnId: "t1", stepId: "a", kind: .tool, label: "Read file", status: .done))),
        ])
        let turn = try #require(t.turns.first)
        #expect(TimelineSteps.activity(of: turn, now: Date()).first { $0.toolId == "a" }?.detail == nil)
    }
}
