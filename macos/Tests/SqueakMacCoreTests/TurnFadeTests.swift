import Foundation
import Testing
@testable import SqueakMacCore

struct TurnFadeTests {
    /// The real case: an idle chat with 12 turns of history opens with nothing held yet and the first read not done.
    @Test func anUnreadEmptyTimelineSetsNoFloorSoNoHistoryRowFades() throws {
        let url = try #require(Bundle.module.url(forResource: "timeline-codex-full", withExtension: "json", subdirectory: "native"))
        let page = try JSONDecoder().decode(TimelinePage.self, from: Data(contentsOf: url))
        var t = TurnTimeline()
        t.load(page.events.filter { $0.seq >= 141 }, hasEarlier: true)
        #expect(t.turns.count == 12)
        // Before the read: no floor (the old code took 0 here, so all 12 history rows started at opacity 0).
        let early = TurnFade.floor(held: 0, firstReadDone: false)
        #expect(early == nil)
        #expect(!(0..<12).contains { TurnFade.fades(index: $0, floor: early, followsEnd: true) })
        // After it, the history is the floor; only a later turn fades.
        let floor = TurnFade.floor(held: t.turns.count, firstReadDone: true)
        #expect(floor == 12)
        #expect(!TurnFade.fades(index: 11, floor: floor, followsEnd: true))
        #expect(TurnFade.fades(index: 12, floor: floor, followsEnd: true))
        #expect(!TurnFade.fades(index: 12, floor: floor, followsEnd: false))
    }

    @Test func aNewChatReadEmptyFadesItsFirstTurn() {
        #expect(TurnFade.floor(held: 0, firstReadDone: true) == 0)
    }
}
