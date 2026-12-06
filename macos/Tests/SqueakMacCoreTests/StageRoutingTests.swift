import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct StageRoutingTests {
    private let room = StageContext(roomShown: true)
    private let zoomed = StageContext(zoomedSessionKey: "duck-1", roomShown: true)
    private let chatPage = StageContext(chatSessionKey: "chat-1")

    // MARK: Origin

    @Test func theZoomIsTheOriginWhileItIsUpThenTheChatThenTheRoomThenTheDashboard() {
        #expect(StageContext(zoomedSessionKey: "z", chatSessionKey: "c", roomShown: true).origin == .zoom(sessionKey: "z"))
        #expect(StageContext(chatSessionKey: "c", roomShown: true).origin == .chat(sessionKey: "c"))
        #expect(StageContext(roomShown: true).origin == .room)
        #expect(StageContext().origin == .dashboard)
        #expect(StageContext(zoomedSessionKey: "", chatSessionKey: "").origin == .dashboard)
    }

    // MARK: The table

    @Test func aPlainItemClickOpensTheStageForArtifactsFilesAndChanges() {
        #expect(StageRouting.entry(.navigatorItem(.artifact(pond: "p", path: "/a.canvas")), context: room)
            == StageEntry(.artifact(pond: "p", path: "/a.canvas"), origin: .room))
        #expect(StageRouting.entry(.navigatorItem(.pondFile(root: "/r", path: "x.ts")), context: room)
            == StageEntry(.file(root: "/r", path: "x.ts"), origin: .room))
        #expect(StageRouting.entry(.navigatorItem(.diff(session: "s", path: "a.ts")), context: zoomed)
            == StageEntry(.changes(session: "s", path: "a.ts", stream: nil), origin: .zoom(sessionKey: "duck-1")))
        #expect(StageRouting.entry(.navigatorItem(.reviewAll(session: "s", stream: nil)), context: room)
            == StageEntry(.changes(session: "s", path: nil, stream: nil), origin: .room))
    }

    @Test func toolsMemoryAndTasksStayPinsWhenClickedThroughTheNavigator() {
        #expect(StageRouting.entry(.navigatorItem(.tool(.terminal)), context: room) == nil)
        #expect(StageRouting.entry(.navigatorItem(.notebook), context: room) == nil)
        #expect(StageRouting.entry(.navigatorItem(.task("t")), context: room) == nil)
    }

    @Test func openArtifactAndOpenCanvasAreTheArtifactInTheStage() {
        #expect(StageRouting.entry(.artifact(pond: "p", path: "/b.png"), context: chatPage)
            == StageEntry(.artifact(pond: "p", path: "/b.png"), origin: .chat(sessionKey: "chat-1")))
    }

    @Test func aPictureOrDocumentChipOpensTheStageButASystemFileDoesNot() {
        #expect(StageRouting.entry(.imageChip(path: "/x/shot.png", pond: "p"), context: room)
            == StageEntry(.artifact(pond: "p", path: "/x/shot.png"), origin: .room))
        #expect(StageRouting.entry(.imageChip(path: "/x/archive.zip", pond: "p"), context: room) == nil)
    }

    @Test func aDiffAndAFileOpenAsTheirOwnWork() {
        let stream = TabStream(workspaceId: "w", branch: "b")
        #expect(StageRouting.entry(.pondDiff(session: "s", path: nil, stream: stream), context: room)
            == StageEntry(.changes(session: "s", path: nil, stream: stream), origin: .room))
        #expect(StageRouting.entry(.pondFile(root: "/r", path: "a.md"), context: .init())
            == StageEntry(.file(root: "/r", path: "a.md"), origin: .dashboard))
    }

    @Test func theRoomCardChipOpensTheStageFromTheRoomOrTheZoom() {
        let a = WorkArtifact(id: "1", kind: .canvas, title: "Board", openPath: "/p/board.canvas")
        #expect(StageRouting.entry(.roomArtifactChip(a, pond: "p"), context: room)
            == StageEntry(.artifact(pond: "p", path: "/p/board.canvas"), origin: .room))
        #expect(StageRouting.entry(.roomArtifactChip(a, pond: "p"), context: zoomed)?.origin == .zoom(sessionKey: "duck-1"))
    }

    @Test func railExpandOpensThePickedItemOrTheToolsFullViewButNotTasksOrPeople() {
        #expect(StageRouting.entry(.railExpand(.changes, picked: .diff(session: "s", path: "a.ts")), context: room)?.work
            == .changes(session: "s", path: "a.ts", stream: nil))
        #expect(StageRouting.entry(.railExpand(.files, picked: nil), context: room)?.work == .tool(.files))
        #expect(StageRouting.entry(.railExpand(.terminal, picked: nil), context: zoomed)
            == StageEntry(.tool(.terminal), origin: .zoom(sessionKey: "duck-1")))
        #expect(StageRouting.entry(.railExpand(.notebook, picked: nil), context: room)?.work == .tool(.notebook))
        #expect(StageRouting.entry(.railExpand(.tasks, picked: .task("t")), context: room) == nil)
        #expect(StageRouting.entry(.railExpand(.people, picked: nil), context: room) == nil)
    }

    @Test func aChatLinkOpensFromThatChatOrComesBackToTheZoom() {
        #expect(StageRouting.entry(.chatLink(path: "/a.png", pond: "p", chatSessionKey: "chat-9"), context: room)
            == StageEntry(.artifact(pond: "p", path: "/a.png"), origin: .chat(sessionKey: "chat-9")))
        #expect(StageRouting.entry(.chatLink(path: "/a.png", pond: "p", chatSessionKey: "duck-1"), context: zoomed)?.origin == .zoom(sessionKey: "duck-1"))
    }

    @Test func noPlainClickWayIsAPinBecauseEveryRowIsAStageEntryOrAnExplicitNil() {
        // Every entry point either opens the Stage or is a tool the next lane pins; none of them is a tab by default.
        let ways: [StageWay] = [
            .navigatorItem(.artifact(pond: "p", path: "/a")), .navigatorItem(.pondFile(root: "/r", path: "a")),
            .navigatorItem(.diff(session: "s", path: "a")), .navigatorItem(.reviewAll(session: "s", stream: nil)),
            .artifact(pond: "p", path: "/a"), .imageChip(path: "/a.png", pond: "p"),
            .pondDiff(session: "s", path: nil, stream: nil), .pondFile(root: "/r", path: "a"),
            .roomArtifactChip(WorkArtifact(id: "1", kind: .design, title: "T", openPath: "/a"), pond: "p"),
            .railExpand(.changes, picked: nil), .chatLink(path: "/a.png", pond: "p", chatSessionKey: "c"),
        ]
        for way in ways { #expect(StageRouting.entry(way, context: room) != nil, "\(way)") }
    }

    // MARK: The Duck on the bar

    @Test func theDuckOnTheBarIsTheOneTheWorkCameFromElseTheMostRecentOpenDuck() {
        let now = Date()
        let candidates = [
            StageRouting.DuckCandidate(sessionKey: "old", lastActive: now.addingTimeInterval(-600)),
            StageRouting.DuckCandidate(sessionKey: "new", lastActive: now),
            StageRouting.DuckCandidate(sessionKey: "closed", lastActive: now.addingTimeInterval(60), isOpen: false),
        ]
        #expect(StageRouting.duck(preferred: "card-duck", candidates: candidates) == "card-duck")
        #expect(StageRouting.duck(preferred: nil, candidates: candidates) == "new")
        #expect(StageRouting.duck(preferred: "", candidates: candidates) == "new")
        #expect(StageRouting.duck(preferred: nil, candidates: [.init(sessionKey: "c", isOpen: false)]) == nil)
        #expect(StageRouting.duck(preferred: nil, candidates: []) == nil)
        #expect(StageRouting.duck(of: .changes(session: "s", path: nil, stream: nil)) == "s")
        #expect(StageRouting.duck(of: .artifact(pond: "p", path: "/a")) == nil)
    }

    // MARK: Esc

    @Test func escClosesTheDrawerFirstThenReturnsToTheOriginAndAZoomOriginRezoomsThatDuck() {
        var stage = StageState()
        let entry = StageRouting.entry(.artifact(pond: "p", path: "/a.canvas"), context: zoomed)!
        stage.open(entry.work, origin: entry.origin, duck: "duck-1")
        stage.settle()
        let drawerOpened = stage.openDrawer()
        #expect(drawerOpened)
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false, stage: stage.escapeState) == .closeStageDrawer)
        let first = stage.escape()
        #expect(first == .closedDrawer)
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false, stage: stage.escapeState) == .closeStage)
        guard case .closed(let origin) = stage.escape() else { Issue.record("the Stage did not close"); return }
        #expect(StageRouting.landing(after: origin) == .rezoom(sessionKey: "duck-1"))
    }

    @Test func everyOriginHasItsLanding() {
        #expect(StageRouting.landing(after: .room) == .room)
        #expect(StageRouting.landing(after: .dashboard) == .dashboard)
        #expect(StageRouting.landing(after: .chat(sessionKey: "c")) == .chat(sessionKey: "c"))
        #expect(StageRouting.landing(after: .zoom(sessionKey: "z")) == .rezoom(sessionKey: "z"))
    }

    @Test func openingWhileUpKeepsTheFirstOriginSoEscStillGoesBackToTheStart() {
        var stage = StageState()
        let first = StageRouting.entry(.artifact(pond: "p", path: "/a"), context: zoomed)!
        stage.open(first.work, origin: first.origin, duck: "duck-1")
        let second = StageRouting.entry(.pondFile(root: "/r", path: "x"), context: room)!
        let opened = stage.open(second.work, origin: second.origin, duck: nil)
        #expect(opened == .replaced)
        stage.settle()
        guard case .closed(let origin) = stage.escape() else { Issue.record("no close"); return }
        #expect(origin == .zoom(sessionKey: "duck-1"))
    }

    // MARK: The drawer's shortcuts

    @Test func theDrawerShortcutsAreCommandUpAndCommandDown() {
        #expect(ShortcutRegistry.chords(for: .stageChatOpen) == [KeyChord("\u{2191}", .command)])
        #expect(ShortcutRegistry.chords(for: .stageChatClose) == [KeyChord("\u{2193}", .command)])
    }

    @Test func theDrawerOnlyOpensWithAStageAndADuckAndClosesBack() {
        var bare = StageState()
        let beforeStage = bare.openDrawer()
        #expect(!beforeStage)
        bare.open(.file(root: "/r", path: "a"), origin: .room, duck: nil)
        let noDuck = bare.openDrawer()
        #expect(!noDuck)
        var withDuck = StageState()
        withDuck.open(.file(root: "/r", path: "a"), origin: .room, duck: "d")
        let up = withDuck.openDrawer()
        #expect(up && withDuck.drawerIsOpen)
        let down = withDuck.closeDrawer()
        #expect(down && !withDuck.drawerIsOpen)
    }
}
