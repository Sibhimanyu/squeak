import Foundation
import Testing

@testable import SqueakMacCore

// Spec 16.5a. The fixture (Fixtures/room-cards/trace-posts.json) is the Room wire as the daemon serves it: `onBehalf` on a
// finish line and on a trace line (its id starts `fb:trace:`), a Duck-to-Duck post (`toSessionId`), and an ordinary post.
@Suite("Room trace lines")
struct RoomTraceTests {
    private func posts() throws -> [RoomPost] {
        let url = try #require(Bundle.module.url(forResource: "trace-posts", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode([RoomPost].self, from: Data(contentsOf: url))
    }

    private func items(_ posts: [RoomPost]) -> [RoomItem] {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, threads: [], turns: nil, tasks: nil))
        return RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 1_780_000_300), calendar: Calendar(identifier: .gregorian))
    }

    private func messages(_ posts: [RoomPost]) -> [RoomMessage] {
        items(posts).compactMap { if case .group(let g) = $0 { g } else { nil } }.flatMap(\.messages)
    }

    @Test func onBehalfDecodes() throws {
        let p = try posts()
        #expect(p[0].onBehalf && p[1].onBehalf && !p[3].onBehalf)
        #expect(p[0].fallback && !p[0].isTrace, "a finish line keeps its written-by-Squeak mark")
        #expect(p[1].isTrace && !p[1].fallback)
    }

    private func systemLines(_ posts: [RoomPost]) -> [RoomSystemLine] {
        items(posts).compactMap { if case .system(let s) = $0 { s } else { nil } }
    }

    @Test func aTracePostBecomesASystemLineWithAMiniAvatarAndNoGroup() throws {
        let line = try #require(systemLines(try posts()).first { $0.id == "fb:trace:s1:t9" })
        let trace = try #require(line.trace)
        #expect(trace.text == "Upma changed the timer for Sibhi")
        #expect(trace.turnId == "t9", "Details goes to the turn")
        #expect(PondClick.target(line: line) == .turn(duck: trace.sessionId, turnId: "t9"))
        #expect(!messages(try posts()).contains { $0.id == "fb:trace:s1:t9" }, "a trace is not in the Duck's message group")
    }

    @Test func aFinishLineIsNotATrace() throws {
        let m = try #require(messages(try posts()).first { $0.id == "p1" })
        #expect(m.parts == [.text("Upma wrote the finish line.", .normal)])
        #expect(m.fallback)
    }

    @Test func aDuckToDuckPostIsCollapsedByDefault() throws {
        let line = try #require(items(try posts()).compactMap { if case .system(let s) = $0, s.id == "p3" { s } else { nil } }.first)
        let note = try #require(line.handoff)
        #expect(note.to == "Kiwi" && note.fullMessage != nil)
        #expect(!RoomDisclosure().isOpen)
        #expect(!messages(try posts()).contains { $0.id == "p3" }, "it is not also a plain message")
    }

    @Test func ordinaryPostsAreUnchanged() throws {
        let m = try #require(messages(try posts()).first { $0.id == "p4" })
        #expect(m.parts == [.text("An ordinary post.", .normal)] && !m.fallback)
    }

    @Test func oldJsonWithoutOnBehalfDecodes() throws {
        let p = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":1,"id":"fb:trace:x","text":"t"}"#.utf8))
        #expect(!p.onBehalf && !p.isTrace)
    }
}
