import Foundation
import Testing

@testable import SqueakMacCore

// The Owner's own words read "You" in the thread panel, whatever their origin (a Cliq post carries the Owner's full name).
@Suite struct DuckThreadOwnerAuthorTests {
    private func item(_ name: String, me: Bool = false) -> DuckThreadItem {
        DuckThreadItem(id: "room-1", kind: .room, at: Date(timeIntervalSince1970: 1), author: .init(kind: .person, name: name, me: me), text: "hi")
    }
    private func written(_ items: [DuckThreadItem], owner: String? = nil) -> (DuckThreadPanelPlan.Who, String)? {
        guard case .message(_, let who, let name, _, _, _, _) = DuckThreadPanelPlan.rows(items, owner: owner)[0] else { return nil }
        return (who, name)
    }

    @Test func aPostFromCliqTheDaemonMarksAsTheOwnersReadsYou() {
        let r = written([item("Sibhimanyu V", me: true)])
        #expect(r?.0 == .me && r?.1 == "You")
    }

    @Test func aPostWithoutTheFlagStillReadsYouByTheOwnersName() {
        let r = written([item("Sibhimanyu V")], owner: "Sibhimanyu V")
        #expect(r?.0 == .me && r?.1 == "You")
    }

    @Test func aMembersPostKeepsTheirName() {
        let r = written([item("Aarav")], owner: "Sibhimanyu V")
        #expect(r?.0 == .person && r?.1 == "Aarav")
    }

    @Test func theFlagDecodesFromTheDaemonsAuthor() throws {
        let a = try JSONDecoder().decode(DuckThreadAuthor.self, from: Data(#"{"kind":"person","name":"Sibhimanyu V","me":true}"#.utf8))
        #expect(a.me)
        let b = try JSONDecoder().decode(DuckThreadAuthor.self, from: Data(#"{"kind":"person","name":"Aarav"}"#.utf8))
        #expect(!b.me)
    }
}

// One identity for a Duck's look: any chat of a Duck resolves to the Duck's own colour seed.
@Suite struct DuckLookBookTests {
    private func thread(_ session: String, seed: String?, duckId: String? = nil) -> RoomThread {
        var t = RoomThread(sessionId: session, title: "Puddle", state: .idle, name: "Puddle")
        t.colourSeed = seed; t.duckId = duckId
        return t
    }

    @Test func theSameDucksChatsAllDrawFromItsSeed() {
        let book = DuckLookBook(threads: [thread("s-old", seed: "seed-puddle"), thread("s-new", seed: "seed-puddle")])
        #expect(book.seed(forSession: "s-old") == "seed-puddle")
        #expect(book.seed(forSession: "s-new") == "seed-puddle")
        #expect(ThreadDuck.index(for: book.seed(forSession: "s-old")) == ThreadDuck.index(for: book.seed(forSession: "s-new")))
    }

    @Test func theRosterFillsWhatTheThreadsDoNotCarryAndTheThreadWins() {
        let duck = PondDuck(id: "d1", name: "Puddle", colourSeed: "roster-seed", currentSessionId: "s-cur")
        let book = DuckLookBook(threads: [thread("s-other", seed: "thread-seed")], roster: [duck])
        #expect(book.seed(forSession: "s-cur") == "roster-seed")
        #expect(book.seed(forSession: "s-other") == "thread-seed")
    }

    @Test func aChatNoDuckOwnsDrawsFromItsOwnId() {
        #expect(DuckLookBook.empty.seed(forSession: "lone-chat") == "lone-chat")
        #expect(DuckLookBook(threads: [thread("s1", seed: nil)]).seed(forSession: "s1") == "s1")
    }

    // Every model that feeds an avatar carries the daemon's seed: a roster row, a Room thread's decoded wire form.
    @Test func theRosterRowAndTheDecodedRoomThreadCarryTheSeed() throws {
        let row = RoomRoster.row(PondDuck(id: "d1", name: "Puddle", colourSeed: "seed-puddle", currentSessionId: "s1"))
        #expect(row.colourSeed == "seed-puddle")
        let json = #"{"sessionId":"s1","title":"t","state":"idle","duckId":"d1","colourSeed":"seed-puddle"}"#
        let t = try JSONDecoder().decode(RoomThread.self, from: Data(json.utf8))
        #expect(t.colourSeed == "seed-puddle")
    }
}
