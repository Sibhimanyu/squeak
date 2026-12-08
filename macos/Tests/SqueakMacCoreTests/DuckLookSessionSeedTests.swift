import Foundation
import Testing

@testable import SqueakMacCore

// The sidebar, the desk glance and the Archived page colour a Duck from the seed the daemon puts on its chat, never from a hash
// of the chat's key: the same seed the Room draws.
@Suite struct DuckLookSessionSeedTests {
    private func native(_ extra: String = "") throws -> HostSession {
        let json = #"{"id":"n1","cwd":"/x","agent":"claude","model":"m","permissionMode":"default","status":"idle","prunedThrough":0"# + extra + "}"
        return NativeAdapter.map(try JSONDecoder().decode(NativeSession.self, from: Data(json.utf8)), overlay: nil)
    }

    @Test func theSeedOnTheChatReachesTheSession() throws {
        #expect(try native(#","colourSeed":"seed-teal""#).colourSeed == "seed-teal")
        #expect(try native().colourSeed == nil)
        #expect(try native(#","colourSeed":"""#).colourSeed == nil)
    }

    @Test func theBookResolvesEveryIdAChatIsHeldBy() throws {
        let s = try native(#","colourSeed":"seed-teal""#)
        let book = DuckLookBook(sessions: [s])
        #expect(book.daemonSeed(forSession: s.key.stringValue) == "seed-teal")
        #expect(book.daemonSeed(forSession: s.key.hostSessionId) == "seed-teal")
        #expect(book.daemonSeed(forSession: "n1") == "seed-teal")
        #expect(book.seed(forSession: "n1") == "seed-teal")
    }

    @Test func aChatWithoutASeedKeepsTheOldLook() throws {
        let s = try native()
        let book = DuckLookBook(sessions: [s])
        #expect(book.daemonSeed(forSession: s.key.stringValue) == nil)
        #expect(book.seed(forSession: s.key.stringValue) == s.key.stringValue)
    }

    @Test func theArchivedPageCarriesTheSeed() throws {
        var s = try native(#","colourSeed":"seed-teal""#)
        s.archivedAt = Date(timeIntervalSince1970: 100)
        let entries = ArchivedPage.entries(sessions: [s], shared: [], title: { $0.label })
        #expect(entries.first?.colourSeed == "seed-teal")
    }
}
