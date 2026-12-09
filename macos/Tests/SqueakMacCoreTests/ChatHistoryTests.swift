import XCTest

@testable import SqueakMacCore

final class ChatHistoryTests: XCTestCase {
    private func chat(_ id: String, _ title: String, at: TimeInterval?) -> (session: HostSession, title: String, place: String) {
        let s = HostSession(
            key: SessionKey(provider: "x-squeak", hostSessionId: id), title: title, agent: "claude", state: .idle,
            lastActivityAt: at.map { Date(timeIntervalSince1970: $0) })
        return (s, title, "ws · br")
    }

    func testQueryKeepsTitleMatchesAndHostHitsWithSnippet() {
        let hit = ChatSearchHit(sessionId: "b", in: "message", snippet: "add a zebra here", start: 6, length: 5)
        let rows = ChatHistory.rows(
            chats: [chat("a", "Zebra fix", at: 5), chat("b", "Other", at: 9), chat("c", "Nope", at: 7)], query: "zebra", hits: [hit])
        XCTAssertEqual(rows.map(\.title), ["Other", "Zebra fix"])
        XCTAssertEqual(rows[0].snippet, "add a zebra here")
        XCTAssertEqual(rows[0].highlight, 6..<11)
        XCTAssertNil(rows[1].highlight)
    }

    func testRowMarkComesFromTheDaemonsStatusNotTheStateWord() {
        var working = chat("w", "Working", at: 3)
        working.session.state = .idle
        working.session.chatStatus = ChatStatus(working: true, busy: true, needsYou: nil, recent: true)
        var old = chat("o", "Old daemon", at: 2)
        old.session.state = .working
        let rows = ChatHistory.rows(chats: [working, old], query: "")
        XCTAssertEqual(rows.first { $0.title == "Working" }?.mark?.kind, .working)
        XCTAssertNil(rows.first { $0.title == "Old daemon" }?.mark)
    }

}
