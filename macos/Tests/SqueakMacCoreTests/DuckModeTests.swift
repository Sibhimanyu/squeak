import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct DuckModeTests {
    private func key(_ id: String) -> SessionKey { SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: id) }
    private let t0 = Date(timeIntervalSince1970: 1_000_000)
    private func chat(_ id: String, duck: String? = nil, branch: String? = nil, cwd: String? = nil, ago: Double, title: String = "", archived: Bool = false) -> HostSession {
        var s = HostSession(key: key(id), title: title.isEmpty ? id : title, branch: branch, cwd: cwd, lastActivityAt: t0.addingTimeInterval(-ago),
                            archivedAt: archived ? t0 : nil)
        s.duckId = duck
        return s
    }
    private let main = MainPlace(projectId: "p", pondName: "Pond", rootPath: "/repo", branch: "main")

    @Test func ducksAreNewestFirstOneRowPerDuck() {
        let rows = DuckList.rows([
            chat("a1", duck: "A", branch: "x", ago: 500), chat("b", duck: "B", branch: "y", ago: 10),
            chat("a2", duck: "A", branch: "x", ago: 100), chat("c", branch: "z", ago: 300),
        ], main: nil)
        #expect(rows.map(\.session.key.hostSessionId) == ["b", "a2", "c"])
    }

    @Test func archivedChatsAreNotDucks() {
        let rows = DuckList.rows([chat("a", duck: "A", ago: 10, archived: true), chat("b", duck: "B", ago: 20)], main: nil)
        #expect(rows.map(\.session.key.hostSessionId) == ["b"])
    }

    @Test func groupsByBranchNewestGroupFirst() {
        let rows = DuckList.rows([
            chat("a", duck: "A", branch: "x", cwd: "/wt/x", ago: 100), chat("b", duck: "B", branch: "y", cwd: "/wt/y", ago: 5),
            chat("c", duck: "C", branch: "x", cwd: "/wt/x", ago: 50), chat("m", duck: "M", cwd: "/repo", ago: 200),
        ], main: main)
        let groups = DuckList.groups(rows)
        #expect(groups.map(\.label) == ["y", "x", "main"])
        #expect(groups[1].rows.map(\.session.key.hostSessionId) == ["c", "a"])
        let branches = DuckList.branches(rows)
        #expect(branches.map(\.duckCount) == [1, 2, 1])
        #expect(branches[1].lead?.key.hostSessionId == "c")
    }

    @Test func workWithListsOtherDucksThenBranchesNeverMainOrSelf() {
        let rows = DuckList.rows([
            chat("me", duck: "ME", branch: "mine", cwd: "/wt/mine", ago: 1), chat("o", duck: "O", branch: "other", cwd: "/wt/o", ago: 2, title: "Login"),
            chat("o2", duck: "O2", branch: "other", cwd: "/wt/o", ago: 3), chat("m", duck: "M", cwd: "/repo", ago: 4),
        ], main: main)
        let t = DuckList.joinTargets(rows, excluding: key("me"))
        #expect(t.map(\.id) == ["duck:O", "duck:O2", "branch:other"])
        #expect(t[0].place == .join(duckId: "O"))
        #expect(t[2].place == .joinBranch("other"))
    }

    @Test func ducksModeFoldsStreamsAndMainIntoOnePondRow() {
        let sessions = [chat("a", duck: "A", branch: "x", cwd: "/wt/x", ago: 10), chat("m", duck: "M", cwd: "/repo", ago: 20)]
        var a = sessions[0]; a.repoName = "pond"; var m = sessions[1]; m.repoName = "pond"
        let flat = SidebarTreeBuilder.build([a, m], now: t0, mains: [main], ducksMode: true)
        #expect(flat.projects.count == 1 && flat.projects[0].workspaces.count == 1)
        let w = flat.projects[0].workspaces[0]
        #expect(w.isDucks && !w.isMain && w.chats.count == 2)
        let off = SidebarTreeBuilder.build([a, m], now: t0, mains: [main])
        #expect(off.projects[0].workspaces.count == 2)
    }

    /// Live shape (2026-11-22): the host's /native/sessions carries duckId and branch; the daemon's /state does not carry duckId.
    @Test func duckIdAndBranchComeFromTheHostList() throws {
        let host = #"{"id":"d7d89252-31b6-4f65-9c77-74f46c6ea5aa","workspaceId":"87d08ded","cwd":"/x/hong-kong","agent":"claude","title":"Rebuild and Improve Website Content","status":"idle","branch":"rethink-presence","duckId":"b661a98c-97be-4b39-8a02-4287efbf2c10"}"#
        let ns = try JSONDecoder().decode(NativeSession.self, from: Data(host.utf8))
        let h = NativeAdapter.map(ns, overlay: nil)
        #expect(h.duckId == "b661a98c-97be-4b39-8a02-4287efbf2c10")
        #expect(h.branch == "rethink-presence")
        let old = try JSONDecoder().decode(NativeSession.self, from: Data(#"{"id":"a","status":"idle"}"#.utf8))
        #expect(NativeAdapter.map(old, overlay: nil).duckId == nil)
    }

    @Test func ducksModeNeverShowsMainOnAnyPath() {
        // 22.6: the one front door decides, not a place line. Every Pond, with or without Main, starts Pond-wide and
        // shows no Main choice; a Stream only when the caller named it.
        for hasMain in [true, false] {
            let pond = PondSummary(id: "p", name: "A", projectId: "proj", start: PondStartAnswer(may: true, runsOn: .here, scope: "pond"))
            let subject = PondStartDoor.Subject(pond: pond, projectId: "proj", name: "A", isPlainFolder: !hasMain, hasMain: hasMain, ducksMode: true)
            let wide = PondStartDoor.open(subject)
            #expect(wide.context.pondWide && wide.context.choice == .new && !wide.context.showsPicker)
            #expect(PondStartDoor.open(subject, stream: "w").context.choice == .existing("w"))
        }
    }

    @Test func pondWideStartSendsNoPlaceAtAll() {
        // A Pond-wide Duck chose nothing: no Main, no Stream, nothing new.
        let none = NewChatIn.Placement(main: false, newWorkspace: false, workspaceId: nil, place: nil)
        var ctx = PondThreadContext(pondId: "p", pondName: "A", projectId: "proj", choice: .new, showsPicker: false)
        ctx.pondWide = true
        #expect(ctx.choice.workspaceId == nil && ctx.choice != .main)
        #expect(none == .init(main: ctx.choice == .main, newWorkspace: false, workspaceId: ctx.choice.workspaceId, place: nil))
    }

    @Test func privateOnlyWhereThereIsSomeoneToHideFrom() {
        #expect(!NewDuckControls.showsPrivate(people: 1, runsOnOwner: false))
        #expect(NewDuckControls.showsPrivate(people: 2, runsOnOwner: false))
        #expect(NewDuckControls.showsPrivate(people: nil, runsOnOwner: false))
        #expect(!NewDuckControls.showsPrivate(people: 3, runsOnOwner: true))
    }

}

