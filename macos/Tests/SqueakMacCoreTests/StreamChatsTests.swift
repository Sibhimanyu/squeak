import Foundation
import Testing
@testable import SqueakMacCore

/// Ponds start folded and a double-click toggles; a Stream lists its Ducks from the daemon's `duckList` (one row per Duck, not
/// per chat), in the daemon's order, open ones then closed; a click routes to the Duck's current chat.
@Suite struct StreamChatsTests {
    private func chat(_ id: String, duck: String?, at: TimeInterval) -> HostSession {
        var s = HostSession(key: SessionKey(provider: "claude-squeak", hostSessionId: NativeAdapter.keyPrefix + id), title: "T-" + id, repoName: "p", cwd: "/p", state: .idle,
                            lastActivityAt: Date(timeIntervalSince1970: at))
        s.duckId = duck
        return s
    }
    private func stream(_ ducks: [StreamDuckWire]) -> PondStream { PondStream(id: "w", ducks: ducks.map(\.id), duckList: ducks) }
    private let a = StreamDuckWire(id: "a", name: "Upma", state: .open)
    private let b = StreamDuckWire(id: "b", name: "Kiwi", state: .working)
    private let c = StreamDuckWire(id: "c", name: "Pip", state: .needsYou)

    @Test func oneRowPerDuckNotPerChatAndTheNewestChatIsTheCurrentOne() {
        let out = StreamDucks.sections(stream: stream([b, a]), sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "b", at: 30), chat("3", duck: "a", at: 20), chat("4", duck: "z", at: 99)])
        #expect(out.open.map(\.name) == ["Kiwi", "Upma"])
        #expect(out.open.map(\.chatTitle) == ["T-2", "T-3"])
        #expect(out.open.map(\.key?.hostSessionId) == [NativeAdapter.keyPrefix + "2", NativeAdapter.keyPrefix + "3"])
    }

    @Test func theDaemonsCurrentSessionWinsOverANewerChat() {
        var duck = a; duck.currentSessionId = "1"
        let out = StreamDucks.sections(stream: stream([duck]), sessions: [chat("1", duck: "a", at: 10), chat("2", duck: "a", at: 50)])
        #expect(out.open.map(\.chatTitle) == ["T-1"])
    }

    @Test func theDaemonsOrderAndStatesAreDrawnAsSentNothingIsReordered() {
        let out = StreamDucks.sections(stream: stream([a, c, b]), sessions: [])
        #expect(out.open.map(\.name) == ["Upma", "Pip", "Kiwi"])
        #expect(out.open.map(\.status) == [.idle, .needsYou, .working])
        #expect(out.open.map(\.mark) == [.idle, .waiting, .working])
    }

    @Test func closedDucksAreListedNotLeftOutAndAnArchivedChatLeavesNoKey() {
        var closed = a; closed.state = .closed
        let out = StreamDucks.sections(stream: stream([b, closed]), sessions: [chat("1", duck: "a", at: 1)])
        #expect(out.open.map(\.id) == ["b"] && out.closed.map(\.id) == ["a"] && out.closed[0].isClosed)
        #expect(out.closed[0].key?.hostSessionId == NativeAdapter.keyPrefix + "1")
        var gone = chat("3", duck: "a", at: 5); gone.archivedAt = Date()
        #expect(StreamDucks.sections(stream: stream([a]), sessions: [gone]).open.first?.key == nil)
        #expect(StreamDucks.sections(stream: PondStream(id: "e"), sessions: [chat("1", duck: "a", at: 1)]) == StreamDuckSections())
    }

    @Test func aDuckInTwoStreamsIsListedUnderBothAndOnlyOnceEach() {
        let sessions = [chat("1", duck: "a", at: 1)]
        #expect(StreamDucks.sections(stream: PondStream(id: "x", duckList: [a]), sessions: sessions).open.count == 1)
        #expect(StreamDucks.sections(stream: PondStream(id: "y", duckList: [a, b, a]), sessions: sessions).open.count == 2)
    }

    @Test func pondsStartFoldedAndToggleOpen() {
        #expect(!SidebarOpenSet.isOpen("p", in: ""))
        let opened = SidebarOpenSet.toggled("p", in: "")
        #expect(SidebarOpenSet.isOpen("p", in: opened))
        #expect(!SidebarOpenSet.isOpen("p", in: SidebarOpenSet.toggled("p", in: opened)))
        #expect(SidebarOpenSet.streamKey(project: "p", stream: "main") != SidebarOpenSet.streamKey(project: "q", stream: "main"))
    }

}

@Suite("Sidebar fold plan")
struct SidebarFoldPlanTests {
}

/// The owner's greenroom contradictions (2026-11-25, captured from the live `GET /native/projects/<id>/ducks`): the tiles said
/// "Open 2, 25 in all" while the list said "4 of 27", Pickle was Working in the list and Idle on its tab, Dhol read "main" in
/// the list and "sibhimanyu/hi" in the subheader, and a nameless "Unreleased items" import showed Open. One roster now feeds all.
@Suite("One Pond roster")
struct RosterOneListTests {
    private let body = #"""
    {"ducks":[
     {"id":"d-pickle","projectId":"p","name":"Pickle","chatTitle":"Fix Bugs Using Ducklings","colourSeed":"s-pickle","open":true,"currentSessionId":"s-pickle",
      "streams":[{"workspaceId":"w1","branch":"sibhimanyu/i-have-a-list-of-bugs","title":"Silver Turtle"}],"streamLabels":["sibhimanyu/i-have-a-list-of-bugs"],
      "state":"working","activity":"working","chatStatus":{"activity":"working","working":1,"needsYou":0},"ducklingsRunning":1,"statusLine":"Working · 1 duckling on audit","heading":"Pickle","lastActiveAt":1795611167070},
     {"id":"d-dhol","projectId":"p","name":"Dhol","chatTitle":"Branch Setup","colourSeed":"s-dhol","open":true,"currentSessionId":"s-dhol",
      "streams":[{"workspaceId":"w2","branch":"sibhimanyu/hi","title":"Lily Salamander"}],"streamLabels":["sibhimanyu/hi"],
      "state":"idle","activity":"idle","chatStatus":{"activity":"idle","working":0,"needsYou":0},"ducklingsRunning":0,"statusLine":"Idle · 4m","heading":"Dhol","lastActiveAt":1795610823857},
     {"id":"d-ruby","projectId":"p","name":"Zoom SDK","lastName":"Ruby 2","chatTitle":"Zoom SDK","colourSeed":"s-ruby","open":false,"currentSessionId":"s-ruby",
      "streamLabels":["Pond"],"state":"error","activity":"error","chatStatus":{"activity":"idle","working":0,"needsYou":0},"ducklingsRunning":0,"statusLine":"Closed 3d ago","heading":"Zoom SDK","lastActiveAt":1795595728351},
     {"id":"d-unreleased","projectId":"p","chatTitle":"Unreleased items","colourSeed":"s-un","open":false,"currentSessionId":"s-un",
      "streamLabels":["Pond"],"state":"idle","activity":"idle","chatStatus":{"activity":"idle","working":0,"needsYou":0},"ducklingsRunning":0,"statusLine":"Closed 30d ago","heading":"Unreleased items","lastActiveAt":1793000000000}
    ],
    "counts":{"open":2,"working":1,"needsYou":0,"closed":2,"total":4}}
    """#

    private struct Reply: Decodable {
        var ducks: [PondDuck]
        var counts: PondCounts
        init(from decoder: Decoder) throws {
            struct Lossy: Decodable { var d: PondDuck?; init(from decoder: Decoder) throws { d = try? PondDuck(from: decoder) } }
            let c = try decoder.container(keyedBy: Keys.self)
            ducks = try c.decode([Lossy].self, forKey: .ducks).compactMap(\.d)
            counts = try c.decode(PondCounts.self, forKey: .counts)
        }
        enum Keys: String, CodingKey { case ducks, counts }
    }

    private func reply() throws -> Reply { try JSONDecoder().decode(Reply.self, from: Data(body.utf8)) }

    private func chat(_ id: String) -> HostSession {
        HostSession(key: SessionKey(provider: "squeak", hostSessionId: id), title: id, repoName: "p", branch: "main", cwd: "/w", state: .idle,
                    lastActivityAt: Date(), workspaceName: "w")
    }

    @Test func tilesListAndHeaderAreTheSameRows() throws {
        let r = try reply()
        let l = PondHomeLayout.buildRoster(ducks: r.ducks, sessions: ["s-pickle", "s-dhol", "s-ruby", "s-un"].map(chat), detail: nil, me: "Me", hostIdFor: { $0.key.hostSessionId })
        #expect(l.duckCount == r.counts.total)
        for scope in PondDashboardScope.tiles { #expect(l.count(in: scope) == r.counts.count(scope), "\(scope.title)") }
        #expect(l.filtered(query: "", scope: .open).duckCount == r.counts.open)
    }

    @Test func aNamelessClosedImportStaysClosedWithItsTitle() throws {
        let r = try reply()
        let l = PondHomeLayout.buildRoster(ducks: r.ducks, sessions: [], detail: nil, me: "Me", hostIdFor: { $0.key.hostSessionId })
        let row = try #require(l.threads.first { $0.duckId == "d-unreleased" })
        #expect(!row.isOpen && row.heading == "Unreleased items" && row.statusLine == "Closed 30d ago")
        #expect(l.count(in: .open) == 2 && l.count(in: .closed) == 2)
    }

}

/// A Stream's Ducks from the daemon's `duckList`: open ones in the daemon's order, then the Closed fold in its order; the count,
/// the avatars and the page's list all read the same list, and every click on a Stream goes to its page (`StreamRouting`).
@Suite struct StreamClickTests {
    private func wire(_ id: String, _ state: StreamDuckWire.State = .open) -> StreamDuckWire { StreamDuckWire(id: id, name: id.uppercased(), state: state) }

    // The sidebar row and the Dashboard Streams card both call `StreamRouting.destination` with the Stream's pond and id, so one
    // Stream resolves to one destination wherever it is clicked (the source scan in PondDashboardFeedTests pins both call sites).
    @Test func aSidebarRowClickAndADashboardRowClickResolveToTheSameStreamPage() {
        let sidebarRow = SidebarStreams.rows([PondStream(id: "w1", name: "Search", duckList: [wire("a")])])[0]
        let dashboardRow = PondStreamsRail.rows([PondStream(id: "w1", name: "Search", duckList: [wire("a")])])[0]
        let fromSidebar = StreamRouting.destination(pondId: "p", streamId: sidebarRow.id, isPlainFolder: false)
        let fromDashboard = StreamRouting.destination(pondId: "p", streamId: dashboardRow.id, isPlainFolder: false)
        #expect(fromSidebar == .streamPage(pondId: "p", streamId: "w1"))
        #expect(fromSidebar == fromDashboard)
        #expect(StreamRouting.destination(pondId: "p", streamId: "main", isPlainFolder: true) == .room)
    }
}

@Suite("One stream name everywhere")
struct StreamNameTests {
    @Test func renamedStreamUsesItsOwnTitle() {
        #expect(StreamName.resolve(title: "Fix the login", name: "hong-kong", branch: "x/hk", repo: "greenroom") == "Fix the login")
    }

    @Test func mainCheckoutIsRepoAndBranch() {
        #expect(StreamName.resolve(title: nil, name: "squeak", branch: "master", repo: "Squeak") == "Squeak · master")
        #expect(StreamName.resolve(title: nil, name: "squeak", branch: nil, repo: "squeak") == "squeak")
    }

}
