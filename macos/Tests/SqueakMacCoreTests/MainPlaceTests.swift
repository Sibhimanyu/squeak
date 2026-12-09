import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct MainPlaceTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let main = MainPlace(projectId: "p", pondName: "squeak", rootPath: "/repos/squeak", branch: "feature/x")

    private func chat(_ id: String, cwd: String, state: SessionState = .finished, source: String = "claude-squeak", ago: TimeInterval = 30) -> HostSession {
        HostSession(key: SessionKey(provider: source, workspaceId: nil, hostSessionId: id), title: "t-\(id)", repoName: "squeak", branch: nil,
                    cwd: cwd, agent: "claude", state: state, lastActivityAt: now.addingTimeInterval(-ago), alive: true)
    }

    private func project(_ extra: String = "") -> NativeProject {
        let json = #"{"id":"p","name":"squeak","rootPath":"/repos/squeak","defaultBranch":"main"\#(extra)}"#
        return try! JSONDecoder().decode(NativeProject.self, from: Data(json.utf8))
    }

    @Test func onlyAGitPondHasAMainPlace() {
        #expect(MainPlace(project: project(#","mainBranch":"main""#))?.branch == "main")
        #expect(MainPlace(project: project(#","kind":"folder""#)) == nil)
    }

    @Test func aChatIsInMainWhenItsFolderIsTheRootWhateverTheSpelling() {
        #expect(main.contains(chat("a", cwd: "/repos/squeak")))
        #expect(main.contains(chat("a", cwd: "/repos/squeak/")))
        #expect(main.contains(chat("a", cwd: "/repos/other/../squeak")))
        #expect(!main.contains(chat("a", cwd: "/workspaces/squeak/mallard")))
        #expect(!main.contains(chat("a", cwd: "/repos/squeak/sub")))
    }

    // MARK: Sidebar grouping

    @Test func mainChatsGroupUnderOneMainRowFirstNeverUnderAStream() {
        let list = [
            chat("s1", cwd: "/workspaces/squeak/mallard", ago: 5),
            chat("m1", cwd: "/repos/squeak", ago: 500),
            chat("m2", cwd: "/repos/squeak", ago: 900),
        ]
        let tree = SidebarTreeBuilder.build(list, now: now, mains: [main])
        let rows = tree.projects[0].workspaces
        #expect(rows.map(\.isMain) == [true, false])
        #expect(rows[0].displayTitle == "Main")
        #expect(rows[0].chats.map(\.title) == ["t-m1", "t-m2"])
        #expect(rows[1].chats.map(\.title) == ["t-s1"])
        // Main leads even though the stream's chat is newer.
        #expect(rows[0].lastActivityAt! < rows[1].lastActivityAt!)
    }

    @Test func theSidebarListsMainOnlyWhileItHasALiveThread() {
        let stream = SidebarWorkspace(id: "squeak/x", name: "mallard", title: nil, branch: "mallard", chats: [], repo: "squeak", foldedMark: nil)
        #expect(MainSidebar.row(main: main, in: [stream]) == nil)
        var withThread = SidebarWorkspace(id: "squeak/m", name: "squeak", title: nil, branch: "feature/x", chats: [chat("m1", cwd: "/repos/squeak")], repo: "squeak", foldedMark: nil)
        withThread.isMain = true
        #expect(MainSidebar.row(main: main, in: [stream, withThread])?.displayTitle == "Main")
        #expect(MainSidebar.row(main: nil, in: [stream, withThread]) == nil)
        var archived = withThread
        archived.chats[0].archivedAt = now
        #expect(MainSidebar.row(main: main, in: [stream, archived]) == nil)
        #expect(MainSidebar.streams([withThread, stream]).map(\.id) == [stream.id])
    }

    // MARK: "In:" picker default

    @Test func newThreadStartsInMainUnlessAStreamWasNamed() {
        #expect(NewChatIn.defaultChoice(hasMain: true, requestedStream: nil, newestStream: "w1") == .main)
        #expect(NewChatIn.defaultChoice(hasMain: true, requestedStream: "w2", newestStream: "w1") == .existing("w2"))
        #expect(NewChatIn.defaultChoice(hasMain: false, requestedStream: nil, newestStream: "w1") == .existing("w1"))
        #expect(NewChatIn.defaultChoice(hasMain: false, requestedStream: nil, newestStream: nil) == .new)
    }

    // MARK: Busy offer

    // MARK: Git status for Main

}
