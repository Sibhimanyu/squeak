import Foundation
import Testing
@testable import SqueakMacCore

/// 05.18 characterisation: the bookkeeping `HistoryModel` and `AppModel`'s history actions did inline, pinned as it was.
@Suite struct HistoryRulesTests {
    private func turn(_ n: Int, text: String = "t") -> NativeTurn {
        let json = #"{"turn":\#(n),"text":"\#(text)","startSeq":\#(n),"endSeq":null,"startCheckpoint":null,"endCheckpoint":null,"files":[],"working":false}"#
        return try! JSONDecoder().decode(NativeTurn.self, from: Data(json.utf8))
    }

    @Test func onlyTheHeldChatHasTurns() {
        let held = [turn(1), turn(2)]
        #expect(HistoryRules.turns(for: "a", hostId: "a", turns: held) == held)
        #expect(HistoryRules.turns(for: "b", hostId: "a", turns: held).isEmpty)
        #expect(HistoryRules.turns(for: nil, hostId: "a", turns: held).isEmpty)
        // No chat held and no chat asked: both nil match, and the held list is (empty) returned as is.
        #expect(HistoryRules.turns(for: nil, hostId: nil, turns: []).isEmpty)
    }

    @Test func loadingAnotherChatSwitchesTheHeldOne() {
        #expect(HistoryRules.switchesHost(current: nil, new: "a"))
        #expect(HistoryRules.switchesHost(current: "a", new: "b"))
        #expect(!HistoryRules.switchesHost(current: "a", new: "a"))
    }

    @Test func aReadLandsOnlyForTheHeldChatAndOnlyWhenItDiffers() {
        let a = [turn(1)], b = [turn(1), turn(2)]
        #expect(HistoryRules.applies(read: b, for: "a", hostId: "a", held: a))
        #expect(!HistoryRules.applies(read: a, for: "a", hostId: "a", held: a))
        #expect(!HistoryRules.applies(read: b, for: "a", hostId: "other", held: a))
    }

    @Test func actionsNeedAHostIdAndNothingRunning() {
        #expect(HistoryRules.canStart(hostId: "a", busy: false))
        #expect(!HistoryRules.canStart(hostId: "a", busy: true))
        #expect(!HistoryRules.canStart(hostId: nil, busy: false))
    }

    @Test func restoreAskIsIdentifiedByItsTurn() {
        let ask = RestoreAsk(hostId: "h", turn: turn(3))
        #expect(ask.id == 3)
        #expect(ask == RestoreAsk(hostId: "h", turn: turn(3)))
        #expect(ask != RestoreAsk(hostId: "other", turn: turn(3)))
    }
}
