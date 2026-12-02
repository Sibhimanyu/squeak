import Foundation
import Testing
@testable import SqueakMacCore

/// 11.4b: what a Stream click yields with 0, 1 and 2 Ducks, and that a Pond with no Git opens its Room.
@Suite struct StreamClickTests {
    private let a = StreamDuck(id: "a", name: "Upma", mark: .working)
    private let b = StreamDuck(id: "b", name: "Kiwi")

    @Test func noDucksOffersOnlyANewDuck() { #expect(StreamDuckChoice.decide([], isPlainFolder: false) == .newDuck) }
    @Test func oneDuckOpensItDirectly() { #expect(StreamDuckChoice.decide([a], isPlainFolder: false) == .open(a)) }
    @Test func twoDucksAskWhichDuck() { #expect(StreamDuckChoice.decide([a, b], isPlainFolder: false) == .popout([a, b])) }
    @Test func aPondWithNoGitOpensItsRoomWhateverTheDucks() {
        #expect(StreamDuckChoice.decide([], isPlainFolder: true) == .room)
        #expect(StreamDuckChoice.decide([a, b], isPlainFolder: true) == .room)
    }

    private func stream(_ ducks: [String]) throws -> PondStream {
        let ids = ducks.map { "\"\($0)\"" }.joined(separator: ",")
        return try JSONDecoder().decode(PondStream.self, from: Data("{\"id\":\"w\",\"ducks\":[\(ids)]}".utf8))
    }

    @Test func ducksAreTheDaemonsIdsJoinedWithTheRosterNewestFirst() throws {
        let roster = [PondDuck(id: "x", name: "Old", lastActiveAt: 10), PondDuck(id: "y", name: "New", lastActiveAt: 20), PondDuck(id: "z", name: "Other")]
        let out = StreamDuckChoice.ducks(of: try stream(["x", "y", "missing"]), roster: roster)
        #expect(out.map(\.name) == ["New", "Old"])
    }

    @Test func aDuckOpensItsNewestChatElseItsCurrentOne() {
        func chat(_ id: String, duck: String?) -> HostSession {
            var s = HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + id), title: id, repoName: "p", cwd: "/p", state: .idle)
            s.duckId = duck
            return s
        }
        let sessions = [chat("s2", duck: "a"), chat("s1", duck: "a"), chat("s3", duck: nil)]
        #expect(StreamDuckChoice.chat(of: a, in: sessions)?.hostSessionId == NativeAdapter.keyPrefix + "s2")
        let bySession = StreamDuck(id: "q", name: "Q", currentSessionId: "s3")
        #expect(StreamDuckChoice.chat(of: bySession, in: sessions)?.hostSessionId == NativeAdapter.keyPrefix + "s3")
        #expect(StreamDuckChoice.chat(of: b, in: sessions) == nil)
    }
}
