import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Ducks other people started: the sidebar, the changes, starting on the owner's Mac")
struct SharedThreadsTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private func ago(_ s: TimeInterval) -> Date { now.addingTimeInterval(-s) }

    private func detail(role: PondRole = .member, threads: [PondThread], me: String = "me") -> PondDetail {
        let pond = PondSummary(id: "p1", name: "Site", role: role, ownerName: "Sibhi")
        return PondDetail(pond: pond, members: [FlockMember(id: "a", name: "Aarav Patel"), FlockMember(id: "me", name: "Me", you: true)], threads: threads, me: PondMe(id: me, role: role))
    }
    private func thread(_ id: String, _ title: String, by: String = "a", state: String = "idle", at: TimeInterval = 60, isPrivate: Bool = false, waitingOn: String? = nil) -> PondThread {
        var t = PondThread(id: id, title: title, starter: by, starterName: by == "a" ? "Aarav Patel" : "Me", state: state, isPrivate: isPrivate, updatedAt: ago(at))
        t.waitingOn = waitingOn
        return t
    }

    // MARK: Sidebar

    @Test func listsOnlyThreadsSomeoneElseStartedNewestFirstTiesByTitle() {
        let d = detail(threads: [
            thread("t1", "Old", at: 3600), thread("t2", "Mine", by: "me", at: 10), thread("t3", "Newest", at: 30),
            thread("t4", "b same", at: 600), thread("t5", "A same", at: 600),
        ])
        #expect(SharedThreadRows.rows(d, now: now).map(\.title) == ["Newest", "A same", "b same", "Old"])
    }

    @Test func aPrivateThreadNeverGetsARow() {
        let d = detail(threads: [thread("t1", "Secret", at: 5, isPrivate: true), thread("t2", "Open", at: 10)])
        #expect(SharedThreadRows.rows(d, now: now).map(\.threadId) == ["t2"])
    }

    @Test func aMemberStartedThreadInMyOwnPondShows() {
        let d = detail(role: .owner, threads: [thread("t1", "From Aarav", by: "a"), thread("t2", "Mine", by: "me")])
        #expect(SharedThreadRows.rows(d, now: now).map(\.threadId) == ["t1"])
    }

    @Test func anApprovalWaitsOnTheStarterNotOnMe() {
        let d = detail(threads: [thread("t", "Edit", state: "waiting", waitingOn: "approval")])
        let r = SharedThreadRows.rows(d, now: now)[0]
        #expect(r.mark == nil)
        #expect(r.help.contains("Waiting for Aarav Patel to approve"))
    }

    @Test func nothingListedWithoutKnowingWhoIAmOrForAPondThatIsNotActive() {
        var d = detail(threads: [thread("t", "x")])
        d.me = PondMe(id: "")
        d.members = d.members.map { var m = $0; m.you = false; return m }
        #expect(SharedThreadRows.rows(d, now: now).isEmpty)
        var p = detail(threads: [thread("t", "x")])
        p.pond = PondSummary(id: "p1", name: "Site", role: .member, status: "pending")
        #expect(SharedThreadRows.rows(p, now: now).isEmpty)
    }

    // MARK: Changes

    @Test func theStartersAnswerDecodesAndDrawsAsTheNormalListing() throws {
        let json = #"{"files":[{"path":"src/a.ts","changes":4},{"path":"README.md"}],"summary":{"files":2,"added":5,"removed":1},"patch":{"path":"src/a.ts","text":"@@ -1 +1 @@\n-a\n+b","truncated":false},"expiresAt":1800000600000,"future":1}"#
        let c = try JSONDecoder().decode(PondChanges.self, from: Data(json.utf8))
        #expect(PondChangesView.header(c) == "2 files changed")
        #expect(PondChangesView.listing(c).map(\.path) == ["src/a.ts", "README.md"])
        #expect(PondChangesView.listing(c)[0].added == 4)
        #expect(c.patch?.text.hasSuffix("+b") == true)
        let reply = try JSONDecoder().decode(PondChangesReply.self, from: Data(#"{"ready":false,"requestId":"r1"}"#.utf8))
        #expect(!reply.ready && reply.requestId == "r1" && reply.result == nil)
    }

    // MARK: Starting on the owner's Mac

}
