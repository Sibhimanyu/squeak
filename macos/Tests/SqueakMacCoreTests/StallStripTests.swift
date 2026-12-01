import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct StallStripTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func stalled(_ reason: ChatStatus.Reason = .stalled) -> ChatStatus {
        ChatStatus(working: false, busy: true, needsYou: .init(reason: reason), recent: true)
    }

    @Test func textReadsMinutes() {
        #expect(StallStrip.text(since: now.addingTimeInterval(-190), now: now) == "No progress for 3 min")
        #expect(StallStrip.text(since: now.addingTimeInterval(-700), now: now) == "No progress for 11 min")
        #expect(StallStrip.text(since: now.addingTimeInterval(-5), now: now) == "No progress for 3 min")
        #expect(StallStrip.text(since: nil, now: now) == "No progress for 3 min")
    }

    @Test func squeakChatOffersStopAndKeepWaiting() {
        let strip = StallStrip.of(chatStatus: stalled(), stall: DaemonStall(on: "model", since: now.addingTimeInterval(-190)), canKeepWaiting: true, now: now)
        #expect(strip?.text == "No progress for 3 min")
        #expect(strip?.actions == [.stop, .keepWaiting])
        #expect(strip?.actions.map(\.title) == ["Stop", "Keep waiting"])
    }

    @Test func ducklingOnlyStallStillYieldsTheStrip() {
        // The native row carries no `stalled` object: the daemon's chatStatus alone says the chat is stalled.
        let strip = StallStrip.of(chatStatus: stalled(), stall: nil, canKeepWaiting: true, now: now)
        #expect(strip?.text == "No progress for 3 min")
        #expect(strip?.actions == [.stop, .keepWaiting])
    }

    @Test func otherChatsAndOtherReasonsShowNone() {
        #expect(StallStrip.of(chatStatus: stalled(.looping), stall: nil, canKeepWaiting: true) == nil)
        #expect(StallStrip.of(chatStatus: ChatStatus(working: true, busy: true, recent: true), stall: nil, canKeepWaiting: true) == nil)
        // chatStatus is the rule: a leftover `stalled` field does not show it when the daemon says otherwise.
        #expect(StallStrip.of(chatStatus: ChatStatus(working: true, busy: true, recent: true), stall: DaemonStall(on: "model", since: nil), canKeepWaiting: true) == nil)
    }

    @Test func olderDaemonFallsBackToItsStalledField() {
        let strip = StallStrip.of(chatStatus: nil, stall: DaemonStall(on: "model", since: now.addingTimeInterval(-400)), canKeepWaiting: false, now: now)
        #expect(strip?.text == "No progress for 6 min")
        #expect(strip?.actions == [.stop])
    }

    @Test func stalledCountsAsStoppedResponding() {
        #expect(ChatMark(.waiting, waiting: .stalled).words == "Stopped responding")
    }
}
