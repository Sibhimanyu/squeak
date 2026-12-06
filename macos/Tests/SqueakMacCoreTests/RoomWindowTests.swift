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

    @Test func aShortRoomDrawsEverything() {
        #expect(RoomWindow.visible(rowIDs: ids(12), start: nil) == 0..<12)
        #expect(RoomWindow.visible(rowIDs: [], start: nil) == 0..<0)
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

    @Test func aMissingStartFallsBackToTheNewestRows() {
        let range = RoomWindow.visible(rowIDs: ids(200), start: "gone")
        #expect(range.count == TranscriptWindow.initialCount)
    }

    @Test func reachingTheTopRevealsHiddenRowsBeforeAskingTheHost() {
        let all = ids(200)
        let want = RoomWindow.NearTop.reveal(start: all[160 - TranscriptWindow.pageCount])
        #expect(RoomWindow.nearTop(rowIDs: all, start: nil, autoLoadsOlder: true) == want)
        #expect(RoomWindow.nearTop(rowIDs: all, start: nil, autoLoadsOlder: false) == want)
    }

    @Test func atTheTopOfWhatIsLoadedTheHostIsAskedOnlyWhenItAutoloads() {
        let all = ids(30)
        #expect(RoomWindow.nearTop(rowIDs: all, start: nil, autoLoadsOlder: true) == .loadOlder)
        #expect(RoomWindow.nearTop(rowIDs: all, start: nil, autoLoadsOlder: false) == .none)
        #expect(RoomWindow.nearTop(rowIDs: [], start: nil, autoLoadsOlder: false) == .none)
    }

    @Test func revealingAHiddenRowWidensTheWindowToIncludeIt() {
        let all = ids(300)
        let start = RoomWindow.revealing("r10", rowIDs: all, start: nil)
        #expect(start == "r2")
        let range = RoomWindow.visible(rowIDs: all, start: start)
        #expect(range.contains(10))
        #expect(range.upperBound == 300)
    }

    @Test func revealingNearTheStartClampsToTheFirstRow() {
        #expect(RoomWindow.revealing("r3", rowIDs: ids(300), start: nil) == "r0")
    }

    @Test func aDrawnOrUnknownRowNeedsNoReveal() {
        let all = ids(300)
        #expect(RoomWindow.revealing("r299", rowIDs: all, start: nil) == nil)
        #expect(RoomWindow.revealing("r260", rowIDs: all, start: nil) == nil)
        #expect(RoomWindow.revealing("nope", rowIDs: all, start: nil) == nil)
    }
}
