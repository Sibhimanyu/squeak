import Foundation
import Testing
@testable import SqueakMacCore

/// 11.4a view swap: the `sidebarStreams` flag (default off), what a Stream row's click does, pins and empty Streams.
@Suite struct StreamSidebarTests {
    private func row(_ id: String, main: Bool = false, hasRow: Bool = true, ducks: [String] = [], activity: String = "idle") throws -> StreamRow {
        let names = ducks.map { "\"\($0)\"" }.joined(separator: ",")
        let json = "[{\"id\":\"\(id)\",\"name\":\"\(id)\",\"main\":\(main),\"ducks\":[\(names)],\"hasRow\":\(hasRow),\"status\":{\"activity\":\"\(activity)\",\"working\":1,\"needsYou\":1}}]"
        let s = try JSONDecoder().decode([PondStream].self, from: Data(json.utf8))
        return SidebarStreams.rows(s)[0]
    }

    private func chat(_ id: String, ws: String?) -> HostSession {
        HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: id), title: id, repoName: "p", cwd: "/p/\(ws ?? "root")", state: .idle,
                    hostWorkspaceId: ws)
    }

    private func workspace(_ id: String, chats: [HostSession], main: Bool = false) -> SidebarWorkspace {
        var w = SidebarWorkspace(id: "p/\(id)", name: id, title: nil, branch: nil, chats: chats, repo: "p", foldedMark: nil)
        w.isMain = main
        return w
    }

    private func defaults() -> UserDefaults {
        let name = "sidebarStreams-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    @Test func mainOpensItsChatOrStartsADuckWhenItHasNone() throws {
        let main = try row("main", main: true)
        let w = [workspace("root", chats: [chat("m1", ws: nil)], main: true), workspace("w1", chats: [chat("a", ws: "w1")])]
        #expect(StreamClick.target(main, in: w) == .open(workspaceId: "p/root"))
        #expect(StreamClick.target(main, in: [workspace("w1", chats: [chat("a", ws: "w1")])]) == .startInMain)
    }

    @Test func aWorkspaceStreamOpensItsRowOrOffersANewDuckWhenEmpty() throws {
        let w = [workspace("root", chats: [chat("m1", ws: nil)], main: true), workspace("w1", chats: [chat("a", ws: "w1")])]
        #expect(StreamClick.target(try row("w1"), in: w) == .open(workspaceId: "p/w1"))
        #expect(StreamClick.target(try row("w9"), in: w) == .newDuck(hostWorkspaceId: "w9"))
    }

    @Test func pinsFloatToTopAfterMainAndEmptyStreamsStayListed() throws {
        let rows = [try row("main", main: true), try row("w1"), try row("w2"), try row("w3")]
        let w = [workspace("w1", chats: [chat("a", ws: "w1")]), workspace("w3", chats: [chat("c", ws: "w3")])]
        let ordered = StreamClick.pinnedFirst(rows, in: w, pins: ["p/w3"])
        #expect(ordered.map(\.id) == ["main", "w3", "w1", "w2"])   // w2 has no chats and is still drawn
        #expect(StreamClick.pinnedFirst(rows, in: w, pins: []).map(\.id) == rows.map(\.id))
        #expect(StreamClick.pinnedIds(rows, in: w, pins: ["p/w3"]) == ["w3"])
    }

    /// One `/state` where BOTH ids appear: the daemon keys `pondStreams` by the native project id ("proj-1"), the Mac's
    /// Pond record (`PondSummary.id`) is the Flotilla channel id ("pond-channel-7") and carries the project id beside it.
    @Test func pondStreamsAreFoundByTheNativeProjectIdNotTheFlotillaPondId() throws {
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[],"others":[],"pondStreams":{"proj-1":[{"id":"main","main":true,"ducks":["d1"]},{"id":"w1","name":"fix","ducks":["d1"]}],"proj-2":[{"id":"main","main":true,"ducks":[]}]}}"#.utf8))
        let pond = PondSummary(id: "pond-channel-7", name: "greenroom", projectId: "proj-1")
        #expect(pond.id != pond.projectId)
        #expect(StreamLookup.streams(in: state.pondStreams, projectId: pond.projectId).map(\.id) == ["main", "w1"])
        // The old assumption (the Pond record's own id as the key) finds nothing for a shared Pond.
        #expect(StreamLookup.streams(in: state.pondStreams, projectId: pond.id).isEmpty)
        #expect(StreamLookup.streams(in: state.pondStreams, projectId: nil).isEmpty)
    }

}

/// Regression: opening a Pond showed no Streams because the rows came from view-local state filled by a task on the (empty)
/// ForEach. The rows are now a pure function of the daemon's `pondStreams` (held by the AppModel), keyed by project id.
@Suite struct SidebarStreamRowsFromStateTests {
}
