import Foundation
import Testing

@testable import SqueakMacCore

// The Room as a channel (Room v3): one content width shared with the chat, no header or tabs, the composer words.
@Suite("Room channel")
struct RoomChannelTests {
    private func post(_ seq: Int, threadOf: String? = nil, deleted: Bool = false, text: String = "hi") -> RoomPost {
        var p = RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, id: "owner", name: "Sam"), text: text, at: Int64(seq) * 1000)
        p.threadOf = threadOf; p.deleted = deleted
        return p
    }

    @Test func theSideInsetIsNarrowerInANarrowPane() {
        let rows: [(Double, Double)] = [(1200, 24), (741, 24), (740, 24), (739, 20), (500, 20)]
        for (w, want) in rows { #expect(RoomChannel.sideInset(paneWidth: w) == want, "\(w)") }
    }

    @Test func mockMetricsAndTheOneContentWidth() {
        #expect(RoomChannel.composerRadius == 10)
        #expect(RoomChannel.taskRadius == 8 && RoomChannel.taskInset == 12 && RoomChannel.updateRule == 2)
        // One width: the chat's token; the Room's feed and composer cap at it plus the side inset, cards and text end with it.
        #expect(Tokens.Workbench.contentWidth == 780)
        #expect(RoomChannel.columnMax(sideInset: 24) == 780 + 48 && RoomChannel.columnMax(sideInset: 20) == 780 + 40)
        #expect(RoomRowPlan.readingWidth + RoomRowPlan.textInset == Tokens.Workbench.contentWidth)
        #expect(RoomRowPlan.cardWidth == RoomRowPlan.readingWidth && RoomRowPlan.updateWidth == RoomRowPlan.cardWidth)
    }

    @Test func theChannelNameIsThePondsName() {
        #expect(RoomChannel.slug("Abhishri") == "abhishri")
        #expect(RoomChannel.slug("  My  Pond-Two ") == "my-pond-two")
        #expect(RoomChannel.slug("   ") == "room")
        #expect(RoomChannel.placeholder(name: "Abhishri") == "Message Abhishri")
        #expect(RoomChannel.placeholder(name: "  heresay ") == "Message heresay")
        #expect(RoomChannel.placeholder(name: "   ") == "Message the room")
        #expect(RoomChannel.emptyTitle(name: "Abhishri") == "This is the start of #abhishri")
    }

    @Test func theHintNamesTheRealDucks() {
        #expect(RoomChannel.hint(duckNames: ["Bean", "Pip"]) == "Plain messages stay messages. @Bean or @Pip turns one into work.")
        #expect(RoomChannel.hint(duckNames: ["Bean", "Pip", "Moss"]) == "Plain messages stay messages. @Bean or @Pip turns one into work.")
        #expect(RoomChannel.hint(duckNames: [" ", "Bean", "bean"]) == "Plain messages stay messages. @Bean turns one into work.")
        #expect(RoomChannel.hint(duckNames: []) == "Plain messages stay messages. @mention a Duck to turn one into work.")
    }

    @Test func theHintNamesComeFromTheOpenDucksOnly() {
        var bean = RoomThread(sessionId: "s1", title: "chat", state: .idle); bean.duckId = "d1"; bean.name = "Bean"
        var pip = RoomThread(sessionId: "s2", title: "chat", state: .idle); pip.duckId = "d2"; pip.name = "Pip"
        var shut = RoomThread(sessionId: "s3", title: "chat", state: .idle); shut.duckId = "d3"; shut.name = "Moss"; shut.isOpen = false
        let plain = RoomThread(sessionId: "s4", title: "just a chat", state: .idle)
        #expect(RoomChannel.hintDuckNames([bean, shut, plain, pip]) == ["Bean", "Pip"])
        #expect(RoomChannel.hintDuckNames([plain]).isEmpty)
    }

    @Test func lastReplyAndTheRepliesLine() {
        let posts = [post(1), post(2, threadOf: "p1"), post(3, threadOf: "p1"), post(4, threadOf: "p1", deleted: true)]
        #expect(RoomChannel.lastReplyAt(to: "p1", in: posts) == 3000)
        #expect(RoomChannel.lastReplyAt(to: "p9", in: posts) == nil)
        let line = RoomChannel.replyLine(count: 2, lastAt: 3000, clock: { "t\($0)" })
        #expect(line.count == "2 replies" && line.last == "Last reply t3000")
        let one = RoomChannel.replyLine(count: 1, lastAt: nil, clock: { _ in "" })
        #expect(one.count == "1 reply" && one.last == nil)
    }
}
