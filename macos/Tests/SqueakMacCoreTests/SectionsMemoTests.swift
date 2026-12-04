import Foundation
import Testing

@testable import SqueakMacCore

/// The sidebar split walks every chat per call; it must run once per change of its inputs, not once per pond row.
@Suite struct StampMemoTests {
    @Test func equalStampsReuseTheValueAndAChangedOneComputesAgain() {
        let memo = StampMemo<Int, [Int]>()
        var runs = 0
        func read(_ stamp: Int) -> [Int] { memo.value(stamp) { runs += 1; return [stamp] } }
        for _ in 0..<20 { #expect(read(1) == [1]) }
        #expect(runs == 1)
        #expect(read(2) == [2])
        #expect(runs == 2)
        #expect(memo.recomputes == 2)
    }

    @Test func clearingTheFilterIsNotDelayedButTypingIs() {
        #expect(FilterDebounce.delay(for: "") == .zero)
        #expect(FilterDebounce.delay(for: "  ") == .zero)
        #expect(FilterDebounce.delay(for: "a") == FilterDebounce.pause)
    }
}

@Suite struct SectionsMemoTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let root = "/r/squeak"

    private func chat(_ id: String, cwd: String, ago: TimeInterval = 60) -> HostSession {
        HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:\(id)"), title: id, repoName: "squeak", cwd: cwd,
                    state: .finished, lastActivityAt: now.addingTimeInterval(-ago))
    }

    private var directory: PondDirectory {
        PondDirectory(ponds: [PondDirectory.Pond(id: "P", name: "squeak", projectId: "proj", folder: root)],
                      threads: ["squeak-native:a": "P", "squeak-native:b": "P"])
    }

    private func split(_ memo: SectionsMemo, _ token: SectionsMemo.Token, _ tree: SidebarTree) -> SidebarSections {
        memo.value(token) { SidebarSections.split(tree, directory: directory) }
    }

    @Test func manyPondRowsReadOneSplitWhileNothingChanged() {
        let tree = SidebarTreeBuilder.build([chat("a", cwd: root), chat("b", cwd: root, ago: 90)], now: now)
        let memo = SectionsMemo()
        let token = SectionsMemo.Token(treeStamp: 1, directoryStamp: 1, mains: [])
        let first = split(memo, token, tree)
        // The sidebar reads sections for the badge, the count and the duck rows of every pond: N reads, one split.
        for _ in 0..<50 { #expect(split(memo, token, tree) == first) }
        #expect(memo.recomputes == 1)
        #expect(first.chatCount(of: "P") == 2)
    }

    @Test func aNewTreeOrDirectoryOrMainSplitsAgain() {
        let tree = SidebarTreeBuilder.build([chat("a", cwd: root)], now: now)
        let memo = SectionsMemo()
        var token = SectionsMemo.Token(treeStamp: 1, directoryStamp: 1, mains: [])
        _ = split(memo, token, tree)
        token.treeStamp = 2
        _ = split(memo, token, tree)
        #expect(memo.recomputes == 2)
        token.directoryStamp = 2
        _ = split(memo, token, tree)
        #expect(memo.recomputes == 3)
        token.mains = [MainPlace(projectId: "proj", pondName: "squeak", rootPath: root, branch: "main")]
        _ = split(memo, token, tree)
        #expect(memo.recomputes == 4)
        _ = split(memo, token, tree)
        #expect(memo.recomputes == 4)
    }

    @Test func invalidateForcesTheNextReadToSplit() {
        let tree = SidebarTreeBuilder.build([chat("a", cwd: root)], now: now)
        let memo = SectionsMemo()
        let token = SectionsMemo.Token(treeStamp: 1, directoryStamp: 1, mains: [])
        _ = split(memo, token, tree)
        memo.invalidate()
        _ = split(memo, token, tree)
        #expect(memo.recomputes == 2)
    }

    /// The sidebar badge reads the roster without the Room's threads, so a post in any Room cannot change it: the threads
    /// only add an agent and progress, never a name, a chat or whether the duck waits.
    @Test func theForYouFieldsOfARosterDoNotDependOnTheRoomsThreads() {
        let ducks = [PondDuck(id: "a", name: "Ada", currentSessionId: "s1"), PondDuck(id: "b", name: "Bo", currentSessionId: "s2")]
        let thread = RoomThread(sessionId: "s1", title: "T", agent: "claude", state: .idle, name: "Other", isOpen: true)
        let bare = RoomRoster.roster(ducks).open
        let threaded = RoomRoster.roster(ducks, threads: [thread]).open
        #expect(bare.map(\.name) == threaded.map(\.name))
        #expect(bare.map(\.sessionId) == threaded.map(\.sessionId))
        #expect(bare.map(\.waitsOnPerson) == threaded.map(\.waitsOnPerson))
        #expect(bare.map(\.id) == threaded.map(\.id))
    }

    @Test func rowsAndProjectFromCachedSectionsEqualTheOnesFromTheTree() {
        let tree = SidebarTreeBuilder.build([chat("a", cwd: root), chat("b", cwd: root, ago: 90)], now: now)
        let sections = SidebarSections.split(tree, directory: directory)
        #expect(PondScope.duckRows(sections, pond: "P", main: nil) == PondScope.duckRows(tree, directory: directory, mains: [], pond: "P", main: nil))
        #expect(PondScope.project(sections, pond: "P", name: "squeak", ducksMode: true) == PondScope.project(tree, directory: directory, mains: [], pond: "P", name: "squeak", ducksMode: true))
        #expect(PondScope.project(sections, pond: "P", name: "squeak", ducksMode: false).workspaces.flatMap(\.chats).count == 2)
    }
}
