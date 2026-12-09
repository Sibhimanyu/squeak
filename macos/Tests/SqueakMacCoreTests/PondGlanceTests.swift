import Testing
import Foundation
@testable import SqueakMacCore

@Suite struct PondGlanceTests {
    static let now = Date(timeIntervalSince1970: 1_800_000_000)
    static func ago(_ s: TimeInterval) -> Date { now.addingTimeInterval(-s) }
    static func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

    static func thread(_ id: String, by: String, byName: String, state: String, at: TimeInterval, session: String? = nil) -> PondThread {
        var t = PondThread(id: id, title: "T \(id)", starter: by, starterName: byName, state: state, isPrivate: false, updatedAt: ago(at))
        t.sessionId = session
        return t
    }

    static func detail() -> PondDetail {
        PondDetail(
            pond: PondSummary(id: "p", name: "Site"),
            members: [FlockMember(id: "me", name: "Sib", role: .owner, online: true, you: true),
                      FlockMember(id: "a", name: "Aarav", online: true),
                      FlockMember(id: "b", name: "Bea", online: false, lastSeenAt: ago(7200)),
                      FlockMember(id: "c", name: "Cy", online: true)],
            threads: [thread("1", by: "a", byName: "Aarav", state: "working", at: 60),
                      thread("2", by: "a", byName: "Aarav", state: "working", at: 120),
                      thread("3", by: "me", byName: "Sib", state: "awaiting_answer", at: 300, session: "s3"),
                      thread("4", by: "b", byName: "Bea", state: "working", at: 30),
                      thread("5", by: "c", byName: "Cy", state: "finished", at: 10)],
            ripples: (1...8).map { RippleEntry(id: "r\($0)", at: ago(Double($0) * 100), actorName: "Aarav", text: "Aarav started T\($0)") })
    }

    @Test func peopleMostActiveFirstThenNeedsThenOnlineThenYouThenName() {
        let g = PondGlance.build(detail: Self.detail(), local: [], youName: "Sib", now: Self.now)
        #expect(g.people.map(\.name) == ["Aarav", "Bea", "Sib", "Cy"])
        #expect(g.people[0].line == "2 ducks working")
        #expect(g.people[1].line == "Working on T 4")
        #expect(g.people[2].line == "1 duck needs them")
        #expect(g.people[3].line == "Online")
        #expect(g.people.first { $0.name == "Sib" }?.you == true)
    }

    @Test func nowListsNeedsYouFirstThenWorkingNewestFirstWithOwners() {
        let g = PondGlance.build(detail: Self.detail(), local: [], youName: "Sib", now: Self.now)
        #expect(g.now.map(\.title) == ["T 3", "T 4", "T 1", "T 2"])
        #expect(g.now[0].owner == "You"); #expect(g.now[0].state == .needsYou)
        #expect(g.now[1].owner == "Bea")
        #expect(g.now.allSatisfy { $0.threadId != nil })
    }

    @Test func recentIsNewestFirstAndCappedAtSix() {
        let g = PondGlance.build(detail: Self.detail(), local: [], youName: "Sib", now: Self.now)
        #expect(g.recent.count == PondGlance.recentCap)
        #expect(g.recent.map(\.at) == g.recent.map(\.at).sorted(by: >))
    }

}

@Suite struct ThreadGlanceTests {
    static let now = Date(timeIntervalSince1970: 1_800_000_000)

}
