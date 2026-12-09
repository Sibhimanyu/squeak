import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Setup tips")
struct SetupTipsTests {
    var calendar: Calendar {
        var c = Calendar(identifier: .gregorian)
        c.timeZone = TimeZone(identifier: "UTC")!
        return c
    }
    let day0 = Date(timeIntervalSince1970: 1_800_000_000)
    func later(_ days: Double = 0, hours: Double = 0) -> Date { day0.addingTimeInterval(days * 86_400 + hours * 3_600) }

    func calls(wait: TimeInterval = 20 * 60) -> TipFacts {
        TipFacts(phoneOrTelegramSetUp: true, longestQuestionWait: wait)
    }

    @Test func nothingDueShowsNothing() {
        var h = TipHistory()
        #expect(h.tipToShow(facts: TipFacts(), now: day0, calendar: calendar) == nil)
    }

    @Test func neverDuringFirstRun() {
        var h = TipHistory()
        var f = calls()
        f.firstRunActive = true
        #expect(h.tipToShow(facts: f, now: day0, calendar: calendar) == nil)
        #expect(h.lastStartedAt == nil)
        f.firstRunActive = false
        #expect(h.tipToShow(facts: f, now: day0, calendar: calendar) == .phoneCalls)
    }

    // MARK: Triggers

    // MARK: Pace and dismissal

    @Test func oneAtATimeAndAnOnScreenTipStays() {
        var h = TipHistory()
        h.noteTerminalAutomationFailure(at: day0)
        h.noteBackgroundFallbackForAccessibility(at: day0)
        let both = TipFacts()
        #expect(h.tipToShow(facts: both, now: day0, calendar: calendar) == .replyIntoHost)
        #expect(h.tipToShow(facts: both, now: later(hours: 5), calendar: calendar) == .replyIntoHost)
        // Days later it is still the one on screen, not replaced by the other.
        #expect(h.tipToShow(facts: both, now: later(3), calendar: calendar) == .replyIntoHost)
    }

    @Test func atMostOneNewTipADay() {
        var h = TipHistory()
        h.noteTerminalAutomationFailure(at: day0)
        h.noteBackgroundFallbackForAccessibility(at: day0)
        #expect(h.tipToShow(facts: TipFacts(), now: day0, calendar: calendar) == .replyIntoHost)
        h.dismiss(.replyIntoHost, forever: false, now: day0, calendar: calendar)
        // Same day: the next one waits.
        #expect(h.tipToShow(facts: TipFacts(), now: later(hours: 2), calendar: calendar) == nil)
        // Next day it starts.
        #expect(h.tipToShow(facts: TipFacts(), now: later(1), calendar: calendar) == .answerTerminalAgents)
    }

    @Test func notNowHidesForFourteenDays() {
        var h = TipHistory()
        let f = TipFacts(cardsPushedToday: 40)
        #expect(h.tipToShow(facts: f, now: day0, calendar: calendar) == .notificationRules)
        h.dismiss(.notificationRules, forever: false, now: day0, calendar: calendar)
        #expect(h.tipToShow(facts: f, now: later(13), calendar: calendar) == nil)
        #expect(h.tipToShow(facts: f, now: later(14, hours: 1), calendar: calendar) == .notificationRules)
    }

    @Test func dontShowAgainIsForever() {
        var h = TipHistory()
        let f = TipFacts(cardsPushedToday: 40)
        _ = h.tipToShow(facts: f, now: day0, calendar: calendar)
        h.dismiss(.notificationRules, forever: true, now: day0, calendar: calendar)
        #expect(h.tipToShow(facts: f, now: later(400), calendar: calendar) == nil)
    }

    // MARK: Signals

}
