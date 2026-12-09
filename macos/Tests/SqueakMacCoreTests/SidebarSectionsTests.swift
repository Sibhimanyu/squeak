import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct SidebarSectionsTests {
    private func chat(_ id: String, provider: String, repo: String?, cwd: String, at t: TimeInterval) -> HostSession {
        HostSession(
            key: SessionKey(provider: provider, hostSessionId: id), title: id, repoName: repo, cwd: cwd, state: .idle,
            lastActivityAt: Date(timeIntervalSince1970: t))
    }

    private func pond(_ id: String, _ folder: String) -> PondDirectory.Pond {
        PondDirectory.Pond(id: id, name: id, projectId: id, folder: folder)
    }

    @Test func chatsSitUnderTheDirectorysPondsAndTheRestGoToOtherSessions() {
        let now = Date(timeIntervalSince1970: 10_000)
        let sessions = [
            chat("a", provider: "conductor", repo: "squeak", cwd: "/r/squeak", at: 9_900),
            chat("b", provider: "claude-terminal", repo: nil, cwd: "/r/squeak/.context/tab-release", at: 9_950),
            chat("c", provider: "claude-terminal", repo: nil, cwd: "/tmp/scratch", at: 9_990),
            chat("squeak-native:d", provider: "claude-squeak", repo: "mallard", cwd: "/r/mallard", at: 9_800),
            chat("squeak-native:e", provider: "claude-squeak", repo: "stray", cwd: "/r/stray", at: 9_700),
        ]
        let tree = SidebarTreeBuilder.build(sessions, now: now)
        let directory = PondDirectory(
            ponds: [pond("p-squeak", "/r/squeak"), pond("p-mallard", "/r/mallard")],
            threads: ["squeak-native:d": "p-mallard", "squeak-native:e": nil])
        let s = SidebarSections.split(tree, directory: directory)
        #expect(s.chatCount(of: "p-squeak") == 2)
        #expect(s.chatCount(of: "p-mallard") == 1)
        // The host's null and an unplaced folder are Other; a repo name never makes a pond.
        #expect(s.otherSessions.map(\.title) == ["c", "squeak-native:e"])
    }

    @Test func nothingIsLost() {
        let now = Date(timeIntervalSince1970: 10_000)
        let sessions = (0..<6).map { chat("s\($0)", provider: $0 % 2 == 0 ? "conductor" : "codex-terminal", repo: "r\($0)", cwd: "/r/r\($0)", at: 9_000 + Double($0)) }
        let tree = SidebarTreeBuilder.build(sessions, now: now)
        let s = SidebarSections.split(tree, directory: PondDirectory(ponds: [pond("p0", "/r/r0"), pond("p1", "/r/r1")]))
        let total = s.workspacesByPond.values.joined().reduce(0) { $0 + $1.chats.count } + s.otherSessions.count
        #expect(total == 6)
    }

    @Test func historyGoesBackAndForward() {
        var h = NavHistory<String>()
        #expect(!h.canGoBack && !h.canGoForward)
        h.visit(nil); h.visit("a"); h.visit("a"); h.visit("b")
        #expect(h.canGoBack && !h.canGoForward)
        #expect(h.back() == .some("a"))
        #expect(h.back() == .some(nil))
        #expect(h.back() == nil)
        #expect(h.forward() == .some("a"))
        h.visit("c")   // drops "b"
        #expect(!h.canGoForward)
        #expect(h.back() == .some("a"))
    }

}

@Suite struct NavHistoryLastVisitedTests {
}

@Suite struct ChatTabsTests {
    @Test func closingTheOpenTabMovesToItsNeighbour() {
        #expect(ChatTabs.selectionAfterClosing("b", selected: "b", shown: ["a", "b", "c"]) == "c")
        #expect(ChatTabs.selectionAfterClosing("c", selected: "c", shown: ["a", "b", "c"]) == "b")
    }

    @Test func closingTheLastTabLeadsToTheFileTabOrThePondPage() {
        #expect(ChatTabs.afterClosingLast(fileTabOpen: false) == .pondPage)
        #expect(ChatTabs.afterClosingLast(fileTabOpen: true) == .showFile)
        #expect(CloseRouting.route(mainWindowKey: true, tabClosable: ChatTabs.canClose(shown: 1)) == .tab)
    }


}

@Suite struct LiveClockTests {
}

/// 11.4a: the sidebar draws the daemon's `pondStreams` and groups nothing itself.
@Suite struct SidebarPondStreamsTests {
    private func wire(_ json: String) throws -> [PondStream] {
        try JSONDecoder().decode([Failable<PondStream>].self, from: Data(json.utf8)).compactMap(\.value)
    }

    @Test func aDuckInTwoStreamsAppearsUnderBoth() throws {
        let streams = try wire("""
        [{"id":"main","name":"Main","branch":"main","main":true,"ducks":["m"],"status":{"activity":"idle","working":0,"needsYou":0},"added":0,"removed":0,"hasRow":true,"path":null,"lastActiveAt":1000},
         {"id":"w1","name":"Transcript search","branch":"feat/a","main":false,"ducks":["kiwi","upma"],"duckList":[{"id":"kiwi","name":"Kiwi","colourSeed":"k","state":"working"},{"id":"upma","name":"Upma","state":"open"}],"status":{"activity":"working","working":1,"needsYou":0},"added":184,"removed":32,"hasRow":true,"path":"/wt/a","lastActiveAt":3000},
         {"id":"w2","name":"Consent banner","branch":"feat/b","main":false,"ducks":["kiwi","pixel"],"status":{"activity":"needs_you","working":1,"needsYou":1},"added":42,"removed":6,"hasRow":true,"path":"/wt/b","lastActiveAt":2000}]
        """)
        let rows = SidebarStreams.rows(streams)
        #expect(rows.map(\.id) == ["main", "w1", "w2"])   // the daemon's order, untouched
        #expect(rows[1].avatars.map(\.id) == ["kiwi", "upma"] && rows[2].avatars.map(\.id) == ["kiwi", "pixel"])
        #expect(rows[1].avatars.first?.name == "Kiwi" && rows[1].avatars.last?.colourSeed == "upma")
        #expect(rows.filter { $0.avatars.contains { $0.id == "kiwi" } }.count == 2)
    }

    @Test func oneMarkSlotNeedsYouOutranksWorkingAndIdleDrawsNothing() throws {
        let streams = try wire("""
        [{"id":"a","name":"A","ducks":[],"status":{"activity":"working","working":2,"needsYou":0}},
         {"id":"b","name":"B","ducks":[],"status":{"activity":"needs_you","working":1,"needsYou":1}},
         {"id":"c","name":"C","ducks":[],"status":{"activity":"idle","working":0,"needsYou":0}},
         {"id":"d","name":"D","ducks":[],"status":{"activity":"error","working":0,"needsYou":1}}]
        """)
        #expect(SidebarStreams.rows(streams).map(\.mark) == [.working, .waiting, .idle, .failed])
    }

}
