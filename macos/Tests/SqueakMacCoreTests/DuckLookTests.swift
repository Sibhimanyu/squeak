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

    @Test func aMembersPostKeepsTheirName() {
        let r = written([item("Aarav")], owner: "Sibhimanyu V")
        #expect(r?.0 != .me && r?.1 == "Aarav")
    }

}

// One identity for a Duck's look: any chat of a Duck resolves to the Duck's own colour seed.
@Suite struct DuckLookBookTests {
    // The daemon's seed on a chat reaches the session the sidebar draws from (never a hash of the chat key).
    @Test func theSeedOnTheChatReachesTheSession() throws {
        func native(_ extra: String = "") throws -> HostSession {
            let json = #"{"id":"n1","cwd":"/x","agent":"claude","model":"m","permissionMode":"default","status":"idle","prunedThrough":0"# + extra + "}"
            return NativeAdapter.map(try JSONDecoder().decode(NativeSession.self, from: Data(json.utf8)), overlay: nil)
        }
        let s = try native(#","colourSeed":"seed-teal""#)
        #expect(s.colourSeed == "seed-teal")
        #expect(DuckLookBook(sessions: [s]).seed(forSession: "n1") == "seed-teal")
        #expect(try native().colourSeed == nil)
    }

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

}
