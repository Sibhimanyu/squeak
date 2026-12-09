import Foundation
import Testing

@testable import SqueakMacCore

// Phase B2: the Room draws a window of its newest rows, like the chat.
@Suite("Room window")
struct RoomWindowTests {
    private func ids(_ n: Int) -> [String] { (0..<n).map { "r\($0)" } }

    @Test func aLongRoomDrawsOnlyTheNewestRows() {
        let all = ids(500)
        let range = RoomWindow.visible(rowIDs: all, start: nil)
        #expect(range.count == TranscriptWindow.initialCount)
        #expect(range.upperBound == 500)
        #expect(all[range.lowerBound] == "r460")
    }

    @Test func appendsGrowTheWindowAndNeverMoveItsStart() {
        let before = ids(100)
        let start = before[60]
        let after = before + ["new1", "new2"]
        #expect(RoomWindow.visible(rowIDs: before, start: start) == 60..<100)
        #expect(RoomWindow.visible(rowIDs: after, start: start) == 60..<102)
    }

    @Test func olderRowsLoadedInFrontNeverShiftTheWindow() {
        let loaded = ids(100)
        let start = loaded[60]
        let withOlder = (0..<50).map { "old\($0)" } + loaded
        let range = RoomWindow.visible(rowIDs: withOlder, start: start)
        #expect(withOlder[range.lowerBound] == start)
    }

    @Test func reachingTheTopRevealsHiddenRowsBeforeAskingTheHost() {
        let all = ids(200)
        let want = RoomWindow.NearTop.reveal(start: all[160 - TranscriptWindow.pageCount])
        #expect(RoomWindow.nearTop(rowIDs: all, start: nil, autoLoadsOlder: true) == want)
        #expect(RoomWindow.nearTop(rowIDs: all, start: nil, autoLoadsOlder: false) == want)
    }

}

@Suite struct RoomScrollTests {
    @Test func prependKeepsPosition() {
        #expect(RoomScroll.afterPrepend(y: 20, oldDocument: 1000, newDocument: 1800) == 820)
        #expect(RoomScroll.afterPrepend(y: 20, oldDocument: 1000, newDocument: 1000) == 20)
        #expect(RoomScroll.afterPrepend(y: 20, oldDocument: 1000, newDocument: 900) == 20)
    }
}
