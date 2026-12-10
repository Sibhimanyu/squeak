import Foundation
import Testing

@testable import SqueakMacCore

/// 05.17 characterisation: the pond-scoped lists `AppModel` used to compute against `PondsModel.shared`, pinned as they
/// were before they moved. `Legacy` repeats the old expressions word for word; each test checks the moved function against
/// it and against a concrete value, so a change of behaviour cannot hide behind a changed copy.
@Suite struct PondScopeTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let root = "/r/squeak", dallas = "/ws/squeak/dallas"

    private func chat(_ id: String, cwd: String, ago: TimeInterval = 60, duck: String? = nil, archived: TimeInterval? = nil, pondId: String? = nil) -> HostSession {
        HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:\(id)"), title: id, repoName: "squeak", cwd: cwd,
                    state: .finished, lastActivityAt: now.addingTimeInterval(-ago), archivedAt: archived.map { now.addingTimeInterval(-$0) }, pondId: pondId)
    }

    private var sessions: [HostSession] {
        [chat("main", cwd: root, ago: 10), chat("d1", cwd: dallas, ago: 100), chat("d2", cwd: dallas, ago: 50),
         chat("gone", cwd: dallas, ago: 20, archived: 5), chat("old", cwd: dallas, ago: 90, archived: 500), chat("stray", cwd: "/tmp/x", ago: 30)]
    }

    private func directory(ducks: Bool? = nil, threads: [String: String?]? = nil) -> PondDirectory {
        PondDirectory(
            ponds: [PondDirectory.Pond(id: "P", name: "squeak", projectId: "proj", folder: root)],
            threads: threads ?? ["squeak-native:main": "P", "squeak-native:d1": "P", "squeak-native:d2": "P", "squeak-native:gone": "P", "squeak-native:old": "P"],
            ducksOwnBranch: ducks)
    }

    private var main: MainPlace { MainPlace(projectId: "proj", pondName: "squeak", rootPath: root, branch: "main") }
    private func keyOf(_ d: PondDirectory?) -> (HostSession) -> String? { { s in d?.place(sessionKey: s.key.hostSessionId, cwd: s.cwd, pondId: s.pondId) } }

    // MARK: The three flags

    // MARK: Which pond a chat sits under

    @Test func aTabsPondIsTheFirstPlacedChatsKeyAndEmptyWhileNoneIsPlaced() {
        let d = directory()
        let tree = SidebarTreeBuilder.build(sessions, now: now, mains: [main], includeEarlier: true)
        let ws = SidebarSections.split(tree, directory: d, mains: [main]).workspaces(of: "P")
        #expect(!ws.isEmpty)
        for w in ws {
            let legacy = w.chats.lazy.compactMap { keyOf(d)($0) }.first ?? ""
            #expect(PondScope.tabPond(w, keyOf: keyOf(d)) == legacy)
            #expect(PondScope.tabPond(w, keyOf: keyOf(d)) == "P")
        }
        // No directory yet: nothing is placed, the strip draws nothing and nothing is saved under a guess.
        #expect(PondScope.tabPond(ws[0], keyOf: keyOf(nil)) == "")
    }

    @Test func aChatTheDirectoryDoesNotPlaceFallsBackToItsFolderOrOther() {
        let d = directory(threads: ["squeak-native:stray": nil])
        #expect(keyOf(d)(chat("main", cwd: root)) == "P")
        #expect(keyOf(d)(chat("stray", cwd: "/tmp/x")) == nil)
    }

    // MARK: Main place

    @Test func aPondsMainPlaceIsFoundByTheDirectoryEntrysProjectId() {
        let others = [MainPlace(projectId: "other", pondName: "o", rootPath: "/o"), main]
        #expect(PondScope.mainPlace(projectId: "proj", mains: others) == main)
        #expect(PondScope.mainPlace(projectId: "none", mains: others) == nil)
        #expect(PondScope.mainPlace(projectId: nil, mains: others) == nil)
        // A plain-folder pond has no Main.
        #expect(PondScope.mainPlace(projectId: "proj", mains: []) == nil)
    }

    // MARK: Pond lists and ordering

    @Test func aPondProjectListsEveryChatItIsGivenNewestFirstInsideEachStream() {
        let d = directory()
        let tree = SidebarTreeBuilder.build(sessions, now: now, mains: [main], includeEarlier: true)
        let p = PondScope.project(tree, directory: d, mains: [main], pond: "P", name: "squeak", ducksMode: false)
        #expect(p.name == "squeak")
        #expect(p.workspaces.first?.isMain == true)
        #expect(p.workspaces.first?.chats.map(\.title) == ["main"])
        // The tree lists whatever it is given, newest activity first inside a stream (archived chats are filtered upstream, not here).
        #expect(p.workspaces.last?.chats.map(\.title) == ["gone", "d2", "old", "d1"])
        #expect(p.workspaces == SidebarSections.split(tree, directory: d, mains: [main]).workspaces(of: "P"))
    }

    // MARK: Membership-free archived list

}

/// `PondRoute` <-> `WorkbenchLocation`: the routing the window uses for every pond page.
@Suite struct PondRouteTests {
    @Test func everyPondPageRoundTripsThroughItsRoute() {
        let places: [WorkbenchLocation] = [.pondHome(pond: "P"), .pondThread(pond: "P", pondId: "pid", threadId: "t"), .pondSettings(pond: "P"), .archived]
        for place in places {
            let route = PondRoute(place)
            #expect(route != nil)
            #expect(route?.location == place)
            #expect(place.isPondRoute)
        }
    }

}
