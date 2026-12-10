import Foundation
import Testing
@testable import SqueakMacCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

private func chat(_ id: String, age: Double, branch: String? = nil, state: SessionState = .idle) -> HostSession {
    HostSession(
        key: SessionKey(provider: "squeak", hostSessionId: id), title: id, repoName: "p", branch: branch, cwd: "/w/\(id)", state: state,
        lastActivityAt: t0.addingTimeInterval(-age), workspaceName: "ws-\(id)").asTheDaemonWouldSay()
}

private func project(_ chats: [HostSession]) -> SidebarProject {
    SidebarTreeBuilder.build(chats, now: t0).projects.first ?? SidebarProject(name: "p", workspaces: [])
}

private let hostId: @Sendable (HostSession) -> String? = { $0.key.hostSessionId }
private let me = FlockMember(id: "m1", name: "Me", you: true)

@Suite("Pond home layout")
struct PondHomeLayoutTests {

    @Test func aSharedThreadShowsParticipantsAndPresenceRing() {
        let p = project([chat("a", age: 10)])
        var t = PondThread(id: "t1", title: "x", starter: "m1", starterName: "Me", state: "idle", sessionId: "a",
                           participants: [PondParticipant(memberId: "m2", name: "Aarav", lastAt: t0), PondParticipant(memberId: "m1", name: "Me", lastAt: t0.addingTimeInterval(-50)),
                                          PondParticipant(memberId: "m3", name: "Zed", lastAt: t0.addingTimeInterval(-5))])
        t.updatedAt = t0
        let detail = PondDetail(
            pond: PondSummary(id: "p", name: "P"), members: [me, FlockMember(id: "m2", name: "Aarav"), FlockMember(id: "m3", name: "Zed")], threads: [t],
            presence: [PondPresenceEntry(member: "m2", viewing: "t1"), PondPresenceEntry(member: "m3", typingIn: "t1"), PondPresenceEntry(member: "m1", online: false, viewing: "t1")])
        let l = PondHomeLayout.build(project: p, detail: detail, me: "Me", hostIdFor: hostId)
        let row = l.workspaces[0].chats[0]
        #expect(row.shared && row.pondThread == "t1" && row.local != nil)
        #expect(row.people.map(\.id) == ["m1", "m2", "m3"])
        #expect(row.people.map(\.live) == [.none, .viewing, .typing])
        #expect(l.chatCounts["m2"] == 1 && l.chatCounts["m1"] == 1)
        #expect(l.fromFlock.isEmpty)
    }

    @Test func aRemoteThreadLandsUnderItsBranchElseFromTheFlock() {
        let p = project([chat("a", age: 100, branch: "feat/x"), chat("b", age: 200, branch: "feat/y")])
        let mine = FlockMember(id: "m1", name: "Me", you: true)
        let onBranch = PondThread(id: "r1", title: "Remote", starter: "m2", starterName: "Aarav", state: "working", updatedAt: t0, branch: "feat/y")
        let byName = PondThread(id: "r2", title: "ByName", starter: "m2", starterName: "Aarav", updatedAt: t0.addingTimeInterval(-1), workspace: "WS-a")
        let nowhere = PondThread(id: "r3", title: "Lost", starter: "m2", starterName: "Aarav", updatedAt: t0.addingTimeInterval(-2), branch: "other")
        let none = PondThread(id: "r4", title: "Bare", starter: "m2", starterName: "Aarav", updatedAt: t0.addingTimeInterval(-3))
        let detail = PondDetail(pond: PondSummary(id: "p", name: "P"), members: [mine], threads: [onBranch, byName, nowhere, none])
        let l = PondHomeLayout.build(project: p, detail: detail, me: "Me", hostIdFor: hostId)
        // Newest activity first: the workspace the remote thread touched now leads.
        #expect(l.workspaces.map(\.name) == ["ws-b", "ws-a"])
        #expect(l.workspaces[0].chats.map(\.title) == ["Remote", "b"])
        #expect(l.workspaces[0].chats[0].local == nil && l.workspaces[0].chats[0].state == .working)
        #expect(l.workspaces[1].chats.map(\.title) == ["ByName", "a"])
        #expect(l.fromFlock.map(\.title) == ["Lost", "Bare"])
        #expect(l.chatCounts["m2"] == 4)
        #expect(l.fromFlock.first?.hostingLabel == "From the flock")
    }

    @Test func chatsAreNewestFirstAndNothingIsEmptyOnlyWithoutWorkspaces() {
        let p = project([chat("old", age: 500), chat("new", age: 5)])
        let l = PondHomeLayout.build(project: p, detail: nil, me: "Me", hostIdFor: hostId)
        #expect(!l.isEmpty)
        #expect(l.workspaces.flatMap(\.chats).map(\.title) == ["new", "old"])
        #expect(PondHomeLayout.build(project: nil, detail: nil, me: "Me", hostIdFor: hostId).isEmpty)
    }

}

@Suite("Pond dashboard discovery")
struct PondDashboardDiscoveryTests {

    @Test func sharedCountsDoNotDuplicateLocalThreads() {
        let p = project([chat("a", age: 10), chat("private", age: 20)])
        let detail = PondDetail(pond: PondSummary(id: "p", name: "P"), members: [me], threads: [
            PondThread(id: "t1", title: "a", starter: "m1", starterName: "Me", sessionId: "a"),
            PondThread(id: "t2", title: "Remote", starter: "m2", starterName: "Aarav", nest: "Aarav’s Mac"),
        ])
        let l = PondHomeLayout.build(project: p, detail: detail, me: "Me", hostIdFor: hostId)
        #expect(l.count(in: .all) == 3)
        #expect(l.count(in: .shared) == 2)
        let filtered = l.filtered(query: "", scope: .shared)
        #expect(filtered.threadCount == 2)
        #expect(filtered.threads.allSatisfy { $0.shared })
        #expect(filtered.fromFlock.map(\.title) == ["Remote"])
        #expect(filtered.fromFlock.first?.hostingLabel == "Aarav’s Mac")
        #expect(filtered.workspaces.flatMap(\.chats).first?.hostingLabel == "This Mac")
    }

}
