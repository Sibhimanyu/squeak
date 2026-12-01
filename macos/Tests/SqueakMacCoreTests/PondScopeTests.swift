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

    @Test func ducksModeIsTheDirectorysFlagAndNothingElse() {
        #expect(PondScope.ducksMode(nil) == false)
        #expect(PondScope.ducksMode(directory()) == false)
        #expect(PondScope.ducksMode(directory(ducks: false)) == false)
        #expect(PondScope.ducksMode(directory(ducks: true)) == true)
    }

    @Test func hasPondsAndLoadingTellNoPondsFromNotLoadedYet() {
        #expect(PondScope.hasPonds(nil) == false)
        #expect(PondScope.hasPonds(PondDirectory()) == false)
        #expect(PondScope.hasPonds(directory()) == true)
        var load = DirectoryLoad()
        #expect(PondScope.isLoading(directory: nil, load: load) == (load.isLoading))
        #expect(PondScope.isLoading(directory: nil, load: load) == true)
        #expect(PondScope.isLoading(directory: directory(), load: load) == false)
        load.unsupportedHost()
        #expect(PondScope.isLoading(directory: nil, load: load) == false)
    }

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

    @Test func sectionsAreTheTreeUnderTheDirectoryOrAnEmptyDirectory() {
        let tree = SidebarTreeBuilder.build(sessions, now: now, mains: [main])
        #expect(PondScope.sections(tree, directory: directory(), mains: [main]) == SidebarSections.split(tree, directory: directory(), mains: [main]))
        #expect(PondScope.sections(tree, directory: nil, mains: [main]) == SidebarSections.split(tree, directory: PondDirectory(), mains: [main]))
        #expect(PondScope.sections(tree, directory: nil, mains: [main]).workspaces(of: "P").isEmpty)
    }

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

    @Test func ducksModeCollapsesEachDuckToItsNewestChatOnlyInDuckWorkspaces() {
        let d = directory(ducks: true)
        let two = [chat("a1", cwd: dallas, ago: 100, duck: "duck"), chat("a2", cwd: dallas, ago: 10, duck: "duck")].map { s -> HostSession in var s = s; s.duckId = "duck"; return s }
        let dir = PondDirectory(ponds: d.ponds, threads: ["squeak-native:a1": "P", "squeak-native:a2": "P"], ducksOwnBranch: true)
        let tree = SidebarTreeBuilder.build(two, now: now, mains: [main], includeEarlier: true, ducksMode: true)
        let legacy: SidebarProject = {
            var workspaces = SidebarSections.split(tree, directory: dir, mains: [main]).workspaces(of: "P")
            workspaces = workspaces.map { var w = $0; if w.isDucks { w.chats = DuckList.collapse(w.chats) }; return w }
            return SidebarProject(name: "squeak", workspaces: workspaces)
        }()
        #expect(PondScope.project(tree, directory: dir, mains: [main], pond: "P", name: "squeak", ducksMode: true) == legacy)
        let off = PondScope.project(tree, directory: dir, mains: [main], pond: "P", name: "squeak", ducksMode: false)
        #expect(off.workspaces.flatMap(\.chats).count >= legacy.workspaces.flatMap(\.chats).count)
    }

    @Test func duckRowsAreOnePerDuckNewestFirstAndAMainChatIsMarkedMain() {
        let d = directory(ducks: true)
        let tree = SidebarTreeBuilder.build(sessions, now: now, mains: [main], includeEarlier: true)
        let rows = PondScope.duckRows(tree, directory: d, mains: [main], pond: "P", main: main)
        let legacy = DuckList.rows(SidebarSections.split(tree, directory: d, mains: [main]).workspaces(of: "P").flatMap(\.chats), main: main)
        #expect(rows == legacy)
        #expect(PondScope.duckRow(chat("m", cwd: root), main: main).isMain == true)
        #expect(PondScope.duckRow(chat("m", cwd: dallas), main: main).isMain == false)
        #expect(PondScope.duckRow(chat("m", cwd: root), main: nil).isMain == false)
    }

    // MARK: Membership-free archived list

    @Test func aPondsArchivedChatsAreNewestArchivedFirstAndOnlyThatPonds() {
        let d = directory()
        let got = PondScope.archived(sessions, in: "P", keyOf: keyOf(d))
        #expect(got.map(\.title) == ["gone", "old"])
        #expect(got == ThreadArchive.archived(sessions).filter { keyOf(d)($0) == "P" })
        #expect(PondScope.archived(sessions, in: "Q", keyOf: keyOf(d)).isEmpty)
    }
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

    @Test func notAPondPageHasNoRoute() {
        let others: [WorkbenchLocation] = [.home, .usage, .settings(.general), .artifact(pond: "P", path: "/a"),
            .chat(SessionKey(provider: "claude-squeak", hostSessionId: "x")), .compose(.newPond, pond: nil, workspace: nil)]
        for place in others { #expect(PondRoute(place) == nil); #expect(!place.isPondRoute) }
    }

    @Test func routesMapToTheLocationsTheyAlwaysDid() {
        #expect(PondRoute.home(project: "P").location == .pondHome(pond: "P"))
        #expect(PondRoute.thread(project: "P", pondId: "i", threadId: "t").location == .pondThread(pond: "P", pondId: "i", threadId: "t"))
        #expect(PondRoute.settings(project: "P").location == .pondSettings(pond: "P"))
        #expect(PondRoute.archived.location == .archived)
    }

    @Test func sheetIdsAreStablePerKindAndPond() {
        #expect(PondSheet.invite(pondId: "a").id == "invite:a")
        #expect(PondSheet.people(pondId: "a").id == "people:a")
        #expect(PondSheet.askOwner(pondId: "a").id == "ask:a")
    }
}
