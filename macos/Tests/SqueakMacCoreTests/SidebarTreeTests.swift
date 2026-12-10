import Foundation
import Testing
@testable import SqueakMacCore

private func chat(_ id: String, _ title: String, provider: String = "conductor", repo: String = "squeak", branch: String? = nil,
                  cwd: String? = nil, workspace: String? = nil, state: SessionState = .finished, ago: TimeInterval = 60,
                  now: Date) -> HostSession {
    HostSession(key: SessionKey(provider: provider, workspaceId: workspace, hostSessionId: id), title: title, repoName: repo,
                branch: branch, cwd: cwd, agent: provider.hasPrefix("codex") ? "codex" : "claude", state: state,
                lastActivityAt: now.addingTimeInterval(-ago), alive: true, hostWorkspaceId: workspace).asTheDaemonWouldSay()
}

@Suite("Sidebar tree")
struct SidebarTreeTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func projectsWorkspacesAndChatsAreNewestFirst() {
        let list = [
            chat("1", "a", cwd: "/w/squeak/mallard", ago: 900, now: now),
            chat("2", "b", cwd: "/w/squeak/heron", ago: 30, now: now),
            chat("3", "c", cwd: "/w/squeak/mallard", ago: 100, now: now),
            chat("4", "d", repo: "blume", cwd: "/w/blume/x", ago: 5, now: now),
        ]
        let t = SidebarTreeBuilder.build(list, now: now)
        #expect(t.projects.map(\.name) == ["blume", "squeak"])
        let squeak = t.projects[1]
        #expect(squeak.workspaces.map(\.name) == ["heron", "mallard"])
        #expect(squeak.workspaces[1].chats.map(\.title) == ["c", "a"])
    }

    @Test func aWaitingChatKeepsItsPlaceAndTheFoldedRowShowsItsMark() {
        let list = [
            chat("1", "quiet", cwd: "/w/squeak/mallard", ago: 10, now: now),
            chat("2", "asks", cwd: "/w/squeak/mallard", state: .blocked, ago: 500, now: now),
        ]
        let t = SidebarTreeBuilder.build(list, now: now)
        // The blocked chat keeps its place (older, so second) in the tree: no group, no move.
        #expect(t.projects[0].workspaces[0].chats.map(\.title) == ["quiet", "asks"])
        #expect(t.projects[0].workspaces[0].foldedMark == FoldedMark(mark: ChatMark(.waiting, waiting: .answer), count: 1))
        #expect(t.projects[0].foldedMark?.mark.kind == .waiting)
    }

    @Test func foldedMarkIsWaitingThenFailedThenUnreadThenWorkingAndQuietShowsNone() {
        let w = SidebarTreeBuilder.build([
            chat("1", "w", cwd: "/a", state: .working, now: now),
            chat("2", "d", cwd: "/a", state: .finished, now: now),
            chat("3", "e", cwd: "/b", state: .error, now: now),
            chat("4", "i", cwd: "/c", state: .idle, ago: 120, now: now),
            chat("5", "r", cwd: "/d", state: .finished, now: now),
        ], now: now, isUnread: { $0.title == "d" }).projects[0].workspaces
        #expect(w.first { $0.name == "a" }?.foldedMark?.mark.kind == .unread)
        #expect(w.first { $0.name == "b" }?.foldedMark?.mark.kind == .failed)
        #expect(w.first { $0.name == "d" }?.foldedMark == nil)  // finished and read: the age shows
        let c = w.first { $0.name == "c" }
        #expect(c != nil && c?.foldedMark == nil)
    }

    @Test func earlierChatsStayOffUnlessOpen() {
        let old = chat("1", "old", state: .idle, ago: 3 * 86_400, now: now)
        #expect(SidebarTreeBuilder.build([old], now: now).projects.isEmpty)
        #expect(SidebarTreeBuilder.build([old], now: now, keeping: old.key).place(of: old.key) != nil)
    }

}

@Suite("Chat title")
struct ChatTitleTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func fallbackTitleShowsTheFirstMessageOrNewChat() {
        let s = chat("1", "squeak · mallard", branch: "sibhi/mallard", cwd: "/w/squeak/mallard", now: now)
        #expect(ChatTitle.isFallback(s))
        #expect(ChatTitle.resolve(s, headline: "squeak · mallard", firstMessage: "  Fix the\nsplitter  ") == "Fix the splitter")
        #expect(ChatTitle.resolve(s, headline: "squeak · mallard", firstMessage: nil) == "New chat")
        let long = String(repeating: "word ", count: 30)
        #expect(ChatTitle.resolve(s, headline: "x", firstMessage: long).count <= 61)
    }

    @Test func aRealTitleIsLeftAlone() {
        let named = chat("2", "Fix the splitter", cwd: "/w/squeak/mallard", now: now)
        #expect(ChatTitle.resolve(named, headline: "Fix the splitter", firstMessage: "hello") == "Fix the splitter")
    }
}

@Suite("Native workspace names")
struct NativeWorkspaceNameTests {
    @Test func nativeWorkspaceNameBeatsTheProjectFolder() {
        var s = HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:1"), title: "t", repoName: "squeak",
                            branch: "me/mallard", cwd: "/Users/me/squeak", state: .finished, lastActivityAt: Date(), workspaceName: "mallard")
        let t = SidebarTreeBuilder.build([s], now: Date())
        #expect(t.projects[0].workspaces[0].name == "mallard")
        #expect(t.projects[0].workspaces[0].branchLabel == nil)
        s.workspaceName = nil
        #expect(SidebarTreeBuilder.build([s], now: Date()).projects[0].workspaces[0].name == "squeak")
    }

}

@Suite("Chat marks")
struct ChatMarkTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func s(_ state: SessionState, ago: TimeInterval = 60, alive: Bool? = true, approval: Bool? = nil, ask: String? = nil) -> HostSession {
        HostSession(key: SessionKey(provider: "t", hostSessionId: "x"), title: "x", state: state,
                    lastActivityAt: now.addingTimeInterval(-ago), alive: alive, awaitingApproval: approval, pendingQuestion: ask).asTheDaemonWouldSay()
    }

    @Test func foldedPriorityAndCount() {
        let top = FoldedMark.top([ChatMark(.working), ChatMark(.unread), ChatMark(.failed), ChatMark(.failed)])
        #expect(top?.mark.kind == .failed && top?.count == 2)
        #expect(top?.words == "Failed, 2 chats")
        #expect(FoldedMark.top([ChatMark(.working), ChatMark(.waiting, waiting: .approval)])?.words == "Waiting for your approval")
        #expect(FoldedMark.top([]) == nil)
        #expect(FoldedMark.combine([FoldedMark(mark: ChatMark(.unread), count: 2), FoldedMark(mark: ChatMark(.working), count: 5)])
            == FoldedMark(mark: ChatMark(.unread), count: 2))
    }
}

@Suite("Live step line")
struct LiveStepLineTests {
}

@Suite struct QuietWorkingMarkTests {
}

private func stream(title: String?) -> HostSession {
    HostSession(key: SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: "s1"), cwd: "/w/wood-duck", workspaceName: "wood-duck", workspaceTitle: title)
}

@Suite("Stream titles")
struct StreamTitleTests {
}
