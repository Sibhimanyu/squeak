import Foundation
import Testing
@testable import SqueakMacCore

/// A chat repeating a failing step is under Needs you everywhere, by the daemon's word (`chatStatus.needsYou.reason` is
/// `looping`; the rows are the ones its own test wrote), until the daemon stops saying it.
@Suite struct LoopingNeedsYouTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    /// A daemon-written row (`looping` says it repeats a step; `working` says it does not) as a chat of this test's stream.
    private func chat(_ id: String, fixture: String) throws -> HostSession {
        var s = try StatusFixture.session(fixture)
        s.key = SessionKey(provider: "squeak", hostSessionId: id)
        s.title = id; s.repoName = "p"; s.branch = id; s.cwd = "/w/\(id)"
        s.lastActivityAt = now.addingTimeInterval(-30); s.workspaceName = "ws-\(id)"
        // The step's words come with the fleet's row (`looping`); whether the chat needs you is the daemon's `chatStatus`.
        if s.chatStatus?.needsYou?.reason == .looping { s.looping = DaemonLoop(label: "Run npm test", count: 4) }
        return s
    }

    @Test func groupingBoardMarkAndPondStateAgree() throws {
        let l = try chat("l", fixture: "looping")
        #expect(SessionGrouping.kind(of: l, now: now) == .needsYou)
        #expect(DashboardBoard.lane(for: SidebarWorkspace(id: "w", name: "w", branch: "l", chats: [l]), now: now) == .needsYou)
        #expect(ChatMark.of(l, unread: false) == ChatMark(.waiting, waiting: .looping))
        #expect(ChatMark(.waiting, waiting: .looping).words == "Repeating a failing step")
        #expect(PondThreadState(l) == .needsYou)
        #expect(l.loopingSentence == "Repeating a failing step: Run npm test ×4")
    }

    @Test func itLeavesNeedsYouWhenTheDaemonStopsSayingIt() throws {
        let a = try chat("a", fixture: "working")
        #expect(SessionGrouping.kind(of: a, now: now) == .working)
        #expect(ChatMark.of(a, unread: false) == ChatMark(.working))
        #expect(PondThreadState(a) == .working)
        // The step's words alone (an older daemon's flag) do not make a chat need you.
        var idle = try chat("b", fixture: "idle-old")
        idle.looping = DaemonLoop(label: "Run npm test", count: 4)
        #expect(!idle.isLoopingNow && idle.loopingSentence == nil)
        #expect(SessionGrouping.kind(of: idle, now: now) != .needsYou)
        #expect(a.loopingSentence == nil)
    }

    @Test func thePondOverviewCountsItUnderNeedsYouAndTheRowCarriesTheSentence() throws {
        let l = try chat("l", fixture: "looping"), w = try chat("w", fixture: "working")
        let project = SidebarTreeBuilder.build([l, w], now: now).projects[0]
        let layout = PondHomeLayout.build(project: project, detail: nil, me: "Me", hostIdFor: { $0.key.hostSessionId })
        #expect(layout.count(in: .needsYou) == 1)
        #expect(layout.count(in: .working) == 1)
        let row = layout.workspaces.flatMap(\.chats).first { $0.id == l.key.stringValue }
        #expect(row?.isLooping == true)
        #expect(row?.loopSentence == "Repeating a failing step: Run npm test ×4")
        #expect(layout.workspaces.flatMap(\.chats).first { $0.id == w.key.stringValue }?.isLooping == false)
    }

    @Test func thePanelListsItAmongTheThreadsWaitingOnYou() throws {
        func fact(_ s: HostSession) -> PondThreadFact { PondThreadFact(key: s.key, title: s.title, state: s.state, lastActivityAt: s.lastActivityAt, looping: s.isLoopingNow) }
        let waiting = PondOrdering.needsYou([fact(try chat("l", fixture: "looping")), fact(try chat("w", fixture: "working"))])
        #expect(waiting.map(\.title) == ["l"])
    }
}
