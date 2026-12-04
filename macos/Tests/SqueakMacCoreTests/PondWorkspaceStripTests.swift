import Foundation
import SqueakMacCore
import Testing

@Suite struct PondWorkspaceStripTests {
    private let pond = "project-1"
    private let file = TabItem.pondFile(root: "/stream", path: "Sources/A.swift")
    private let diff = TabItem.diff(session: "chat-a", path: "Sources/A.swift")
    private let review = TabItem.reviewAll(session: "chat-a")
    private let artifact = TabItem.artifact(pond: "project-1", path: "/artifacts/Poster.html")

    @Test func oneClickOpensOneItemAndReopeningOnlySelectsIt() {
        var store = TabStore()
        #expect(store.pondItems(pond).isEmpty)
        store.openPondItem(file, in: pond)
        store.openPondItem(diff, in: pond)
        store.openPondItem(file, in: pond)
        store.openPondItem(review, in: pond)
        #expect(store.pondItems(pond) == [file, review, diff])
        #expect(store.currentPondItem(pond) == review)
        #expect(store.pondItems("project-2").isEmpty)
        #expect(store.tabs(pond).isEmpty)
    }

    @Test func anItemFromThePageGoesFirstAmongItemsAndFromATabRightAfterIt() {
        var store = TabStore()
        store.openPondItem(file, in: pond)
        store.deselectPondItem(in: pond) // back on the Dashboard or Room
        store.openPondItem(diff, in: pond)
        #expect(store.pondItems(pond) == [diff, file])
        store.openPondItem(review, in: pond) // from the diff tab
        #expect(store.pondItems(pond) == [diff, review, file])
        store.deselectPondItem(in: pond)
        store.openPondItem(artifact, in: pond, focus: false)
        #expect(store.pondItems(pond) == [artifact, diff, review, file])
    }

    @Test func tabsListOpenDucksFirstNotClosableThenClosedThenItems() {
        let roster = makeRoster()
        let place = DuckRowPlace.chat(sessionId: "s-off", duckId: "off")
        let strip = PondWorkspaceStrip(roster: roster, place: place, items: [file, diff], current: nil)
        let tabs = strip.tabs()
        #expect(tabs.map(\.item) == [.duck("a"), .duck("b"), .duck("no-chat"), .duck("off"), file, diff])
        // Idle Open Ducks close; a Closed Duck's tab and items always do.
        #expect(tabs.filter { $0.duck?.isOpen == true }.allSatisfy { $0.closable })
        #expect(tabs.first { $0.item == .duck("off") }?.closable == true)
        #expect(tabs.suffix(2).allSatisfy { $0.closable && $0.duck == nil && $0.status == nil })
    }

    @Test func anOpenDuckTabClosesOnlyWhileIdle() {
        let idle = ChatStatus(working: false, busy: false, recent: true)
        #expect(PondTabStatus.canClose(status: nil))
        #expect(PondTabStatus.canClose(status: idle))
        #expect(!PondTabStatus.canClose(status: ChatStatus(working: true, busy: true, recent: true)))
        #expect(!PondTabStatus.canClose(status: ChatStatus(working: false, busy: true, needsYou: .init(reason: .question), recent: true)))
        #expect(!PondTabStatus.canClose(status: ChatStatus(working: true, busy: true, recent: true, turnOpen: false, ducklingsRunning: 2)))
        let strip = PondWorkspaceStrip(roster: makeRoster(), place: .room, items: [], current: nil)
        let tabs = strip.tabs(status: { $0.id == "a" ? ChatStatus(working: true, busy: true, recent: true) : idle })
        #expect(tabs.first { $0.item == .duck("a") }?.closable == false)
        #expect(tabs.first { $0.item == .duck("b") }?.closable == true)
    }

    @Test func tabsKeepTheOrderDucksWereOpenedWhateverTheyDo() {
        func roster(active: [String: Int64]) -> DuckRoster {
            RoomRoster.roster([
                PondDuck(id: "a", name: "Ada", currentSessionId: "s-a", lastActiveAt: active["a"], openedAt: 100),
                PondDuck(id: "b", name: "Bo", currentSessionId: "s-b", lastActiveAt: active["b"], openedAt: 200),
                PondDuck(id: "c", name: "Cy", currentSessionId: "s-c", lastActiveAt: active["c"], openedAt: 300)
            ])
        }
        func ids(_ r: DuckRoster) -> [TabItem] {
            PondWorkspaceStrip(roster: r, place: .room, items: [], current: nil).tabs().map(\.item)
        }
        let before = ids(roster(active: ["a": 10, "b": 20, "c": 30]))
        #expect(before == [.duck("a"), .duck("b"), .duck("c")])
        // The oldest Duck works: its activity jumps to the front of the roster, the strip does not move.
        let worked = roster(active: ["a": 999, "b": 20, "c": 30])
        #expect(worked.open.first?.id == "a")
        #expect(ids(worked) == before)
        let jumped = roster(active: ["a": 10, "b": 20, "c": 999])
        #expect(jumped.open.first?.id == "c")
        #expect(ids(jumped) == before)
    }

    @Test func aReopenedDuckLandsOnTheRightAndItemsFollowDucks() {
        let roster = RoomRoster.roster([
            PondDuck(id: "a", name: "Ada", currentSessionId: "s-a", lastActiveAt: 5, openedAt: 900), // re-opened last
            PondDuck(id: "b", name: "Bo", currentSessionId: "s-b", lastActiveAt: 50, openedAt: 200),
            PondDuck(id: "c", name: "Cy", currentSessionId: "s-c", lastActiveAt: 40, openedAt: 300)
        ])
        let strip = PondWorkspaceStrip(roster: roster, place: .room, items: [file], current: nil)
        #expect(strip.tabs().map(\.item) == [.duck("b"), .duck("c"), .duck("a"), file])
    }

    @Test func aDuckTabSaysWhatTheDuckIsDoing() {
        func duck(_ presence: RoomDuckPresence, _ line: String) -> DuckRowAvatar {
            DuckRowAvatar(id: "a", name: "Ada", colourSeed: "a", presence: presence, presenceLine: line, sessionId: "s")
        }
        let working = ChatStatus(working: true, busy: true, recent: true)
        let needs = ChatStatus(working: false, busy: true, needsYou: .init(reason: .approval), recent: true)
        #expect(PondTabStatus.line(for: duck(.idle, "Idle"), status: working) == "Working")
        #expect(PondTabStatus.line(for: duck(.idle, "Idle"), status: working, activity: "Editing auth.ts\u{2026}") == "Working \u{00B7} editing auth.ts")
        #expect(PondTabStatus.line(for: duck(.idle, "Idle"), status: working, activity: "Starting\u{2026}") == "Working")
        #expect(PondTabStatus.line(for: duck(.idle, "Idle"), status: needs) == "Needs you")
        #expect(PondTabStatus.line(for: duck(.idle, "Idle \u{00B7} 4m ago")) == "Idle \u{00B7} 4m")
        #expect(PondTabStatus.line(for: duck(.off, "Closed")) == "Closed")
    }

    @Test func aDuckTabIsTitleOverNamePrefixedStatus() {
        let roster = RoomRoster.roster([
            PondDuck(id: "a", name: "Pip", currentSessionId: "s-a", state: .working),
            PondDuck(id: "off", name: "Cy", isOpen: false, currentSessionId: "s-off", wearsName: false)
        ], threads: [
            thread("s-a", title: "Fix login", state: .working),
            thread("s-off", title: "Old spike", state: .idle)
        ])
        let strip = PondWorkspaceStrip(roster: roster, place: .chat(sessionId: "s-off", duckId: "off"), items: [], current: nil)
        let working = ChatStatus(working: true, busy: true, recent: true)
        let tabs = strip.tabs(status: { $0.id == "a" ? working : nil })
        let pip = tabs.first { $0.item == .duck("a") }
        #expect(pip?.title == "Fix login")
        #expect(pip?.status == "Pip \u{00B7} Working")
        #expect(pip?.help == "Fix login\nPip \u{00B7} Working")
        let off = tabs.first { $0.item == .duck("off") }
        #expect(off?.title == "Old spike")
        #expect(off?.status == "Closed")
        let open = PondWorkspaceStrip(roster: roster, place: .chat(sessionId: "s-a", duckId: "a"), items: [], current: nil)
        #expect(open.tabs(activity: "Editing auth.ts\u{2026}", status: { _ in working }).first?.status == "Pip \u{00B7} Working \u{00B7} editing auth.ts")
    }

    @Test func aMissingNameIsNotWornEvenOpen() throws {
        let json = #"{"id":"d","name":null,"open":true,"chatStatus":{"activity":"idle"},"currentSessionId":"s","title":"Fix login"}"#
        let duck = try PondRowJSON.duck(json)
        #expect(!duck.wearsName)
        let tab = PondWorkspaceStrip(roster: RoomRoster.roster([duck]), place: .dashboard, items: [], current: nil).tabs().first
        #expect(tab?.title == "Fix login")
        #expect(tab?.status == "Idle")
    }

    private func thread(_ id: String, title: String, state: RoomThreadState) -> RoomThread {
        let json = #"{"sessionId":"\#(id)","title":"\#(title)","state":"\#(state.rawValue)"}"#
        return try! JSONDecoder().decode(RoomThread.self, from: Data(json.utf8))
    }

    @Test func onlyTheOpenDucksTabCarriesItsCurrentStep() {
        let roster = RoomRoster.roster([
            PondDuck(id: "a", name: "Ada", currentSessionId: "s-a", state: .working),
            PondDuck(id: "b", name: "Bo", currentSessionId: "s-b", state: .working)
        ])
        let strip = PondWorkspaceStrip(roster: roster, place: .chat(sessionId: "s-a", duckId: "a"), items: [], current: nil)
        let tabs = strip.tabs(activity: "Running tests\u{2026}", status: { _ in ChatStatus(working: true, busy: true, recent: true) })
        #expect(tabs.first { $0.item == .duck("a") }?.status == "Working \u{00B7} running tests")
        #expect(tabs.first { $0.item == .duck("b") }?.status == "Working")
    }

    @Test func firstItemFromADuckGoesBeforeExistingItems() {
        var store = TabStore()
        store.openPondItem(file, in: pond)
        store.deselectPondItem(in: pond)
        store.openPondItem(diff, in: pond, afterDuck: true)
        #expect(store.pondItems(pond) == [diff, file])
    }

    @Test func aShownItemOpensInTheBackgroundEvenIfAlreadyOpen() {
        var store = TabStore()
        store.openPondItem(file, in: pond)
        store.openPondItem(diff, in: pond, focus: false)
        store.openPondItem(diff, in: pond, focus: false)
        #expect(store.pondItems(pond) == [file, diff])
        #expect(store.currentPondItem(pond) == file)
        store.openPondItem(artifact, in: "project-2", focus: false)
        #expect(store.pondItems("project-2") == [artifact])
        #expect(store.currentPondItem("project-2") == nil)
    }

    @Test func closingOnlyChangesItemsAndFallsBackToTheNearestItemOrPage() {
        var store = TabStore()
        let duck = TabItem.duck("a")
        store.open(duck, in: pond)
        store.openPondItem(duck, in: pond)
        store.openPondItem(file, in: pond)
        store.openPondItem(diff, in: pond)
        store.openPondItem(artifact, in: pond)
        let closedDuck = store.closePondItem(duck, in: pond)
        let closedFile = store.closePondItem(file, in: pond)
        #expect(!closedDuck)
        #expect(closedFile)
        #expect(store.currentPondItem(pond) == artifact)
        let closedArtifact = store.closePondItem(artifact, in: pond)
        #expect(closedArtifact)
        #expect(store.currentPondItem(pond) == diff)
        let closedDiff = store.closePondItem(diff, in: pond)
        #expect(closedDiff)
        #expect(store.currentPondItem(pond) == nil)
        #expect(store.tabs(pond).isEmpty)   // the store never holds a Duck tab
        #expect(store.current(pond) == nil)
    }

    @Test func closeCurrentDoesNothingWhenADuckOrPondPageIsShowing() {
        var store = TabStore()
        store.openPondItem(file, in: pond, focus: false)
        let closedFromPage = store.closeCurrentPondItem(in: pond)
        #expect(!closedFromPage)
        #expect(store.pondItems(pond) == [file])
        store.openPondItem(file, in: pond)
        let closedFromItem = store.closeCurrentPondItem(in: pond)
        #expect(closedFromItem)
        #expect(store.pondItems(pond).isEmpty)
    }

    @Test func aSavedDuckTabIsIgnoredAndItemsOpenedBeforeItStayKept() throws {
        let suite = "PondWorkspaceMigration-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var store = TabStore()
        store.openPondItem(file, in: pond, focus: false)
        store.save(pond: pond, to: defaults)
        // An older build also saved a Duck tab under the same Pond key.
        let saved = try #require(defaults.data(forKey: TabStore.defaultsKey(pond)))
        var json = try #require(JSONSerialization.jsonObject(with: saved) as? [String: Any])
        json["tabs"] = [["kind": "duck", "id": "D"]]
        defaults.set(try JSONSerialization.data(withJSONObject: json), forKey: TabStore.defaultsKey(pond))

        store = TabStore(restoring: defaults)
        #expect(store.tabs(pond).isEmpty)
        #expect(store.pondItems(pond) == [file])
    }

    @Test func persistenceSharesThePondKeyAndKeepsClassicTabsIndependent() throws {
        let suite = "PondWorkspaceStripTests-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var classic = TabStore()
        classic.openPreview(.file("legacy.md"), in: pond)
        classic.save(pond: pond, to: defaults)

        var store = TabStore(restoring: defaults)
        #expect(store.pondItems(pond).isEmpty)
        store.openPondItem(file, in: pond)
        store.openPondItem(.notebook, in: pond)
        store.openPondItem(artifact, in: "project-2", focus: false)
        store.openPondItem(diff, in: "")
        store.save(pond: pond, to: defaults)
        store.save(pond: "project-2", to: defaults)

        #expect(defaults.data(forKey: "tabs.pond.project-1") != nil)
        let restored = TabStore(restoring: defaults)
        #expect(restored.pondItems(pond) == [file, .notebook])
        #expect(restored.currentPondItem(pond) == .notebook)
        #expect(restored.pondItems("project-2") == [artifact])
        #expect(restored.pondItems("").isEmpty)
        #expect(restored.previewTab(pond) == .file("legacy.md"))
    }

    @Test func shortcutsFollowTheStripAndCycleAcrossBothKinds() {
        let roster = makeRoster()
        let strip = PondWorkspaceStrip(roster: roster, place: .room, items: [file, diff], current: diff)
        #expect(strip.target(at: 0) == strip.row.ducks.first.map { .duck($0.id) })
        #expect(strip.target(at: 2) == file)
        #expect(strip.target(at: 8) == nil)
        #expect(strip.step(by: 1) == strip.target(at: 0))
        #expect(strip.step(by: -1) == file)
        let room = PondWorkspaceStrip(roster: roster, place: .room, items: [file], current: nil)
        #expect(room.step(by: 1) == strip.target(at: 0))
        #expect(room.step(by: -1) == file)
        let empty = PondWorkspaceStrip(roster: RoomRoster.roster([]), place: .room, items: [], current: nil)
        #expect(empty.step(by: 1) == nil)
    }

    @Test func anClosedDuckAppearsOnlyWhileItsChatIsShowing() {
        let roster = makeRoster()
        let place = DuckRowPlace.chat(sessionId: "s-off", duckId: "off")
        let chat = PondWorkspaceStrip(roster: roster, place: place, items: [file], current: nil)
        #expect(chat.row.ducks.last?.id == "off")
        #expect(chat.row.ducks.last?.isOpen == false)
        #expect(chat.step(by: 1) == file)
        let item = PondWorkspaceStrip(roster: roster, place: place, items: [file], current: file)
        #expect(!item.row.ducks.contains { $0.id == "off" })
        #expect(roster.closed.map(\.id) == ["off"])
    }

    @Test func overflowFadesTheHiddenEdgesOnly() {
        #expect(!PondStripOverflow(contentStart: 0, contentEnd: 80, viewport: 100).isOverflowing)
        let start = PondStripOverflow(contentStart: 0, contentEnd: 180, viewport: 100)
        #expect(!start.leading && start.trailing)
        let end = PondStripOverflow(contentStart: -80, contentEnd: 100, viewport: 100)
        #expect(end.leading && !end.trailing)
        let middle = PondStripOverflow(contentStart: -40, contentEnd: 140, viewport: 100)
        #expect(middle.leading && middle.trailing)
    }

    private func makeRoster() -> DuckRoster {
        RoomRoster.roster([
            PondDuck(id: "a", name: "Ada", currentSessionId: "s-a"),
            PondDuck(id: "b", name: "Bo", currentSessionId: "s-b"),
            PondDuck(id: "off", name: "Cy", isOpen: false, currentSessionId: "s-off"),
            PondDuck(id: "no-chat", name: "Dot")
        ])
    }

    @Test func itemIdentitiesIncludeTheSourceAndKeepFileAndDiffDistinct() {
        #expect(file != .pondFile(root: "/other-stream", path: "Sources/A.swift"))
        #expect(file.fileSource?.root == "/stream")
        #expect(file.fileSource?.path == "Sources/A.swift")
        #expect(diff != .diff(session: "chat-b", path: "Sources/A.swift"))
        #expect(diff.diffSource?.path == "Sources/A.swift")
        #expect(review.diffSource?.session == "chat-a")
        #expect(review.diffSource?.path == nil)
        #expect(file != diff)
    }
}
