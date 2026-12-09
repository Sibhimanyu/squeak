import CoreGraphics
import Foundation
import Testing
@testable import SqueakMacCore

// A drop attaches, and a reply that follows a Quick message shows in the bubble.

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

    @Test func theSameFileTwiceIsOneChip() {
        var a = DuckDropAttachments()
        a.add([drop("/tmp/a.txt")])
        #expect(a.add([drop("/tmp/../tmp/a.txt")]) == 0)
        #expect(a.items.count == 1)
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

}
