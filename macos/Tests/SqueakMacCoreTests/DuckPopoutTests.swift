import CoreGraphics
import Foundation
import Testing
@testable import SqueakMacCore

// Slices 27.4 and 27.11 (spec 27): the popout opens beside the floating duck on the side with room, a drop attaches, and a
// reply that follows a Quick message shows in the bubble.

private let screen = CGRect(x: 0, y: 0, width: 1440, height: 900)
private let popout = CGSize(width: 400, height: 520)
private func duck(x: CGFloat, y: CGFloat) -> CGRect { CGRect(x: x, y: y, width: 104, height: 104) }

@Suite struct DuckPopoutPlacementTests {
    @Test func aDuckAtTheRightEdgeOpensToItsLeft() {
        let r = DuckPopoutPlacement.place(duck: duck(x: 1440 - 104 - 24, y: 32), size: popout, visible: screen)
        #expect(r.arrowEdge == .right)
        #expect(r.frame.maxX == 1312 - DuckPopoutPlacement.gap)
        #expect(r.frame.width == 400 && r.frame.height == 520)
    }

    @Test func aDuckAtTheLeftEdgeOpensToItsRight() {
        let r = DuckPopoutPlacement.place(duck: duck(x: 20, y: 400), size: popout, visible: screen)
        #expect(r.arrowEdge == .left)
        #expect(r.frame.minX == 124 + DuckPopoutPlacement.gap)
    }

    @Test func theSideWithMoreRoomWinsWhenBothFit() {
        let right = DuckPopoutPlacement.place(duck: duck(x: 500, y: 400), size: popout, visible: screen)
        #expect(right.arrowEdge == .left)   // 836 pt right of the duck, 486 left
        let left = DuckPopoutPlacement.place(duck: duck(x: 800, y: 400), size: popout, visible: screen)
        #expect(left.arrowEdge == .right)
    }

    @Test func theFrameIsClampedInsideTheScreenAndTheArrowStillPointsAtTheDuck() {
        // A duck on the floor: the popout centred on it would hang below the screen, so it slides up.
        let d = duck(x: 1312, y: 0)
        let r = DuckPopoutPlacement.place(duck: d, size: popout, visible: screen)
        #expect(r.frame.minY == screen.minY + DuckPopoutPlacement.edgeMargin)
        // The arrow's tip is level with the duck's centre: offset from the popout's top edge.
        #expect(r.arrowOffset == r.frame.maxY - d.midY)
        // A duck at the very top keeps the arrow off the corner.
        let high = DuckPopoutPlacement.place(duck: duck(x: 1312, y: 796), size: popout, visible: screen)
        #expect(high.frame.maxY == screen.maxY - DuckPopoutPlacement.edgeMargin)
        #expect(high.arrowOffset >= DuckPopoutPlacement.arrowInset)
        #expect(high.arrowOffset <= high.frame.height - DuckPopoutPlacement.arrowInset)
    }

    @Test func aShortScreenShrinksTheHeight() {
        let short = CGRect(x: 0, y: 0, width: 1440, height: 400)
        let r = DuckPopoutPlacement.place(duck: duck(x: 1312, y: 100), size: popout, visible: short)
        #expect(r.frame.height == 400 - 2 * DuckPopoutPlacement.edgeMargin)
        #expect(short.insetBy(dx: 0, dy: DuckPopoutPlacement.edgeMargin).contains(r.frame))
    }

    @Test func whenNeitherSideHasTheWidthItOpensAboveOrBelow() {
        let narrow = CGRect(x: 0, y: 0, width: 420, height: 900)
        let low = DuckPopoutPlacement.place(duck: duck(x: 160, y: 40), size: popout, visible: narrow)
        #expect(low.arrowEdge == .bottom)   // above the duck: the arrow is on the popout's bottom edge
        #expect(low.frame.minY == 144 + DuckPopoutPlacement.gap)
        let high = DuckPopoutPlacement.place(duck: duck(x: 160, y: 760), size: popout, visible: narrow)
        #expect(high.arrowEdge == .top)
        #expect(high.frame.maxY == 760 - DuckPopoutPlacement.gap)
        for r in [low, high] {
            #expect(narrow.insetBy(dx: DuckPopoutPlacement.edgeMargin, dy: 0).contains(r.frame))
            // Offset runs along the bottom or top edge, from the left, at the duck's centre.
            #expect(r.arrowOffset == 212 - r.frame.minX)
        }
    }

    @Test func theDuckNeverSitsUnderThePopoutOrItsArrow() {
        for x in stride(from: CGFloat(0), through: 1336, by: 134) {
            for y in stride(from: CGFloat(0), through: 796, by: 133) {
                let d = duck(x: x, y: y)
                let r = DuckPopoutPlacement.place(duck: d, size: popout, visible: screen)
                #expect(!r.windowFrame.intersects(d), "duck at \(x),\(y)")
                #expect(screen.contains(r.frame), "frame at \(x),\(y)")
            }
        }
    }

    @Test func theWindowAddsTheArrowOnTheArrowsSideOnly() {
        let r = DuckPopoutPlacement.place(duck: duck(x: 1312, y: 400), size: popout, visible: screen)
        #expect(r.arrowEdge == .right)
        #expect(r.windowFrame.width == r.frame.width + DuckPopoutPlacement.arrowLength)
        #expect(r.windowFrame.minX == r.frame.minX && r.windowFrame.minY == r.frame.minY && r.windowFrame.height == r.frame.height)
        let left = DuckPopoutPlacement.place(duck: duck(x: 20, y: 400), size: popout, visible: screen)
        #expect(left.windowFrame.minX == left.frame.minX - DuckPopoutPlacement.arrowLength)
    }
}

@Suite struct DuckDropAttachmentsTests {
    private func drop(_ path: String, dir: Bool = false) -> DuckDropAttachments.Dropped {
        .init(url: URL(fileURLWithPath: path), isDirectory: dir)
    }

    @Test func aFileAndAnImageAttachWithTheirKinds() {
        var a = DuckDropAttachments()
        #expect(a.add([drop("/tmp/pricing-v3.PNG"), drop("/tmp/notes.pdf")]) == 2)
        #expect(a.items.map(\.name) == ["pricing-v3.PNG", "notes.pdf"])
        #expect(a.items.map(\.kind) == [.image, .file])
    }

    @Test func foldersAndWebLinksAreNotAttached() {
        var a = DuckDropAttachments()
        let web = DuckDropAttachments.Dropped(url: URL(string: "https://example.com/a.png")!)
        #expect(a.add([drop("/tmp/folder", dir: true), web]) == 0)
        #expect(a.isEmpty)
        #expect(!DuckDropAttachments.accepts([drop("/tmp/folder", dir: true), web]))
        #expect(DuckDropAttachments.accepts([drop("/tmp/folder", dir: true), drop("/tmp/a.txt")]))
    }

    @Test func theSameFileTwiceIsOneChip() {
        var a = DuckDropAttachments()
        a.add([drop("/tmp/a.txt")])
        #expect(a.add([drop("/tmp/../tmp/a.txt")]) == 0)
        #expect(a.items.count == 1)
    }

    @Test func theListStopsAtTheLimitAndRemoveAndClearEmptyIt() {
        var a = DuckDropAttachments()
        let many = (0..<15).map { drop("/tmp/f\($0).txt") }
        #expect(a.add(many) == DuckDropAttachments.limit)
        #expect(a.items.count == DuckDropAttachments.limit)
        a.remove(id: a.items[0].id)
        #expect(a.items.count == DuckDropAttachments.limit - 1)
        a.clear()
        #expect(a.isEmpty)
    }
}

@Suite struct DuckReplyBubbleTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
    private func reply(_ key: String = "k", after: TimeInterval, text: String = "Sunrise it is.") -> DeskGlanceState.Reply {
        .init(key: key, duckName: "Poppy", text: text, at: t0.addingTimeInterval(after))
    }
    private var send: QuickSend { QuickSend(key: "k", at: t0) }

    @Test func aReplyFromThatChatInsideTheWindowMatches() {
        #expect(DuckReplyBubble.match(send, in: [reply(after: 4)])?.text == "Sunrise it is.")
        #expect(DuckReplyBubble.match(send, in: [reply(after: DuckReplyBubble.window)]) != nil)
    }

    @Test func aLateOrEarlyOrOtherChatsReplyDoesNot() {
        #expect(DuckReplyBubble.match(send, in: [reply(after: DuckReplyBubble.window + 1)]) == nil)
        #expect(DuckReplyBubble.match(send, in: [reply(after: -30)]) == nil)
        #expect(DuckReplyBubble.match(send, in: [reply("other", after: 3)]) == nil)
        #expect(DuckReplyBubble.match(nil, in: [reply(after: 3)]) == nil)
    }

    @Test func aReplyKeyedByTheAppSessionKeyMatchesTheHostChatIdTheSendKnows() {
        let appKey = SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:n1").stringValue
        let sent = QuickSend(key: "n1", at: t0)
        #expect(DuckReplyBubble.match(sent, in: [reply(appKey, after: 3)]) != nil)
        #expect(DuckReplyBubble.match(QuickSend(key: "n2", at: t0), in: [reply(appKey, after: 3)]) == nil)
    }

    @Test func theNewestMatchingReplyWins() {
        let r = DuckReplyBubble.match(send, in: [reply(after: 2, text: "first"), reply(after: 6, text: "second")])
        #expect(r?.text == "second")
    }

    @Test func itShowsSixSecondsThenFadesThenGoes() {
        var b = DuckReplyBubble()
        #expect(b.phase(now: t0) == .hidden)
        let shown1 = b.offer(send: send, replies: [reply(after: 3)], now: t0.addingTimeInterval(3))
        #expect(shown1)
        let start = t0.addingTimeInterval(3)
        #expect(b.phase(now: start.addingTimeInterval(5.9)) == .shown)
        guard case .fading(let p) = b.phase(now: start.addingTimeInterval(6 + DuckReplyBubble.fadeDuration / 2)) else {
            Issue.record("expected a fade"); return
        }
        #expect(abs(p - 0.5) < 0.001)
        #expect(b.phase(now: start.addingTimeInterval(6 + DuckReplyBubble.fadeDuration + 0.01)) == .hidden)
        #expect(b.endsAt(now: start) == start.addingTimeInterval(6 + DuckReplyBubble.fadeDuration))
    }

    @Test func theSameReplyNeverShowsTwice() {
        var b = DuckReplyBubble()
        let r = [reply(after: 3)]
        let shown2 = b.offer(send: send, replies: r, now: t0)
        #expect(shown2)
        let shown3 = b.offer(send: send, replies: r, now: t0.addingTimeInterval(1))
        #expect(!shown3)
        b.dismiss()
        let shown4 = b.offer(send: send, replies: r, now: t0.addingTimeInterval(2))
        #expect(!shown4)
        #expect(b.phase(now: t0.addingTimeInterval(2)) == .hidden)
        // A newer reply is a new bubble.
        let shown5 = b.offer(send: send, replies: r + [reply(after: 8)], now: t0.addingTimeInterval(8))
        #expect(shown5)
    }

    @Test func hoverHoldsItAndLeavingGivesAFewMoreSeconds() {
        var b = DuckReplyBubble()
        b.offer(send: send, replies: [reply(after: 3)], now: t0)
        b.hover(true, now: t0.addingTimeInterval(5))
        #expect(b.phase(now: t0.addingTimeInterval(60)) == .shown)
        #expect(b.endsAt(now: t0.addingTimeInterval(60)) == nil)
        b.hover(false, now: t0.addingTimeInterval(60))
        #expect(b.phase(now: t0.addingTimeInterval(61)) == .shown)
        #expect(b.phase(now: t0.addingTimeInterval(62 + DuckReplyBubble.fadeDuration + 0.01)) == .hidden)
    }

    @Test func hoveringAHiddenBubbleDoesNothing() {
        var b = DuckReplyBubble()
        b.hover(true, now: t0)
        #expect(b.phase(now: t0) == .hidden)
        #expect(b.endsAt(now: t0) == nil)
    }

    @Test func dismissGoesAtOnce() {
        var b = DuckReplyBubble()
        b.offer(send: send, replies: [reply(after: 3)], now: t0)
        b.dismiss()
        #expect(b.phase(now: t0.addingTimeInterval(1)) == .hidden)
    }
}

@Suite struct DeskGlanceRepliesDecodeTests {
    @Test func theDaemonsRealGlanceCarriesTheReply() throws {
        let url = try #require(Bundle.module.url(forResource: "state", withExtension: "json", subdirectory: "desk-glance"))
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(contentsOf: url))
        let reply = try #require(state.deskGlance?.replies.first)
        #expect(reply.key == "f")
        #expect(reply.duckName == "Tilly")
        #expect(reply.text == "Sunrise it is. Updated the card.")
    }

    @Test func aReplyWithNoTimeOrTextIsDroppedAndAnOldDaemonHasNone() throws {
        let json = #"{"replies":[{"key":"a","text":"x"},{"key":"b","at":"2026-12-03T11:59:50.000Z"},{"key":"c","text":"ok","at":"2026-12-03T11:59:50.000Z"}]}"#
        let g = try JSONDecoder().decode(DeskGlanceState.self, from: Data(json.utf8))
        #expect(g.replies.map(\.key) == ["c"])
        #expect(try JSONDecoder().decode(DeskGlanceState.self, from: Data("{}".utf8)).replies.isEmpty)
    }
}
