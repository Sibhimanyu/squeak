import Testing
@testable import SqueakMacCore
import Foundation

@Suite struct TranscriptWindowTests {
    private func ids(_ n: Int) -> [String] { (0..<n).map { "r\($0)" } }

    @Test func opensOnNewestWindow() {
        #expect(TranscriptWindow.visible(rowIDs: ids(300), start: nil) == 260..<300)
        #expect(TranscriptWindow.visible(rowIDs: ids(10), start: nil) == 0..<10)
        #expect(!TranscriptWindow.hasHidden(rowIDs: ids(10), start: nil))
        #expect(TranscriptWindow.hasHidden(rowIDs: ids(300), start: nil))
    }

    @Test func startSurvivesAppendsAndPrepends() {
        let r = ids(300)
        #expect(TranscriptWindow.visible(rowIDs: r + ["n1", "n2"], start: "r260") == 260..<302)
        // Two older rows loaded in front: the window still begins at the same row, now two indices later.
        #expect(TranscriptWindow.visible(rowIDs: ["o1", "o2"] + r, start: "r260") == 262..<302)
    }

    @Test func pagingAddsOnePageAndKeepsFirstRowAsAnchor() {
        let r = ids(300)
        let e = TranscriptWindow.expanded(rowIDs: r, start: nil)
        #expect(e?.start == "r230")
        #expect(e?.anchor == "r260")
        let e2 = TranscriptWindow.expanded(rowIDs: r, start: "r230")
        #expect(e2?.start == "r200")
        #expect(e2?.anchor == "r230")
    }

    @Test func pagingClampsAtTheTopAndEndsWhenNothingHidden() {
        let e = TranscriptWindow.expanded(rowIDs: ids(50), start: nil)
        #expect(e?.start == "r0")
        #expect(e?.anchor == "r10")
        #expect(TranscriptWindow.expanded(rowIDs: ids(50), start: "r0") == nil)
        #expect(TranscriptWindow.expanded(rowIDs: ids(5), start: nil) == nil)
    }

    // MARK: A new chat: 0 rows, then growth

    @Test func windowFollowsAChatThatGrowsFromEmpty() {
        #expect(TranscriptWindow.visible(rowIDs: [], start: nil) == 0..<0)
        #expect(TranscriptWindow.visible(rowIDs: ids(22), start: nil) == 0..<22)
        #expect(TranscriptWindow.visible(rowIDs: ids(90), start: nil) == 50..<90)
    }

    @Test func staleStartNeverEmptiesTheWindow() {
        // A start from another chat (or a local echo that was replaced) is not in the rows: the newest rows show.
        #expect(TranscriptWindow.visible(rowIDs: ids(22), start: "local-gone") == 0..<22)
        #expect(TranscriptWindow.visible(rowIDs: ids(80), start: "other-chat-row") == 40..<80)
    }

}

struct TimelinePagingTests {
    @Test func smallPagesStillCoverALongChatInOrderWithNoGapOrRepeat() {
        var log: [TimelineEvent] = []
        var seq = 0
        for n in 1...40 {
            seq += 1
            log.append(TimelineEvent(seq: seq, body: .turnStarted(turnId: "t\(n)", promptMessageId: "native-\(seq)", clientNonce: nil, text: "p\(n)", author: nil, queuedId: nil, auto: false)))
            seq += 1
            log.append(TimelineEvent(seq: seq, body: .turnEnded(turnId: "t\(n)", outcome: .done, error: nil, replyMessageId: nil)))
        }
        func page(before: Int?) -> [TimelineEvent] {
            let startSeqs = log.filter { if case .turnStarted = $0.body { true } else { false } }.map(\.seq).filter { before == nil || $0 < before! }
            guard let from = startSeqs.suffix(TimelinePaging.olderPage).first else { return [] }
            return log.filter { $0.seq >= from && (before == nil || $0.seq < before!) }
        }
        var t = TurnTimeline()
        t.load(page(before: nil), hasEarlier: true)
        #expect(t.turns.count == TimelinePaging.firstPage)
        while let oldest = t.oldestSeq, oldest > 1 {
            let before = t.turns.count
            t.prepend(page(before: oldest), hasEarlier: true)
            #expect(t.turns.count > before)
        }
        #expect(t.turns.count == 40)
        #expect(Set(t.turns.map(\.id)).count == 40)
        #expect(t.turns.first?.prompt == "p1" && t.turns.last?.prompt == "p40")
    }
}
