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

    @Test func aDiffAndAFileOpenAsTheirOwnWork() {
        let stream = TabStream(workspaceId: "w", branch: "b")
        #expect(StageRouting.entry(.pondDiff(session: "s", path: nil, stream: stream), context: room)
            == StageEntry(.changes(session: "s", path: nil, stream: stream), origin: .room))
        #expect(StageRouting.entry(.pondFile(root: "/r", path: "a.md"), context: .init())
            == StageEntry(.file(root: "/r", path: "a.md"), origin: .dashboard))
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

    // MARK: The Duck on the bar

    // MARK: Every artifact opens in the canvas viewer

    private let pondContext = StageContext(roomShown: true, pond: "p")

    @Test func aFileThatIsAnArtifactOpensAsTheArtifactSoThereIsOneViewer() {
        let rows: [(root: String, path: String, abs: String)] = [
            ("/r", "shots/hero.png", "/r/shots/hero.png"), ("/r", "doc/spec.pdf", "/r/doc/spec.pdf"),
            ("/r", "/abs/report.docx", "/abs/report.docx"), ("/r", "deck.html", "/r/deck.html"),
            ("/r", "board.canvas", "/r/board.canvas"), ("/r", "logo.svg", "/r/logo.svg"), ("/r", "notes.md", "/r/notes.md"),
            ("/r", "talk.pptx", "/r/talk.pptx"), ("/r", "clip.mov", "/r/clip.mov"),
        ]
        for row in rows {
            let want = StageEntry(.artifact(pond: "p", path: row.abs), origin: .room)
            #expect(StageRouting.entry(.pondFile(root: row.root, path: row.path), context: pondContext) == want, "pondFile \(row.path)")
            #expect(StageRouting.entry(.navigatorItem(.pondFile(root: row.root, path: row.path)), context: pondContext) == want, "item \(row.path)")
            #expect(StageRouting.entry(.railExpand(.files, picked: .pondFile(root: row.root, path: row.path)), context: pondContext) == want, "rail \(row.path)")
        }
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

}

/// The test adapter for `RoomPostPort`: records what the Stage's prompt box posted to the Room.
final class FakeRoomPostPort: RoomPostPort, @unchecked Sendable {
    struct Post: Equatable { var text: String; var attachments: Int; var context: RoomPostContext? }
    private let lock = NSLock()
    private var recorded: [Post] = []
    var posts: [Post] { lock.withLock { recorded } }

    func post(text: String, attachments: [OutgoingAttachment], context: RoomPostContext?) async {
        lock.withLock { recorded.append(Post(text: text, attachments: attachments.count, context: context)) }
    }
}

@Suite struct StageArtifactComposerTests {
    private let artifact = StageWork.artifact(pond: "p", path: "/p/design/hero.canvas")

    // MARK: The prompt box exists only on artifacts

    @Test func onlyAnArtifactShowsAPromptBar() {
        let table: [(StageKind, Bool)] = [(.artifact, true), (.changes, false), (.file, false), (.tool, false)]
        #expect(Set(table.map(\.0)) == Set(StageKind.allCases), "every kind has a row")
        for (kind, shows) in table { #expect(StagePromptBarPlan.shows(kind) == shows, "\(kind)") }
    }

    // MARK: A send posts to the Room with the artifact attached and no Duck chosen

    @Test func aSendIsARoomPostWithTheArtifactAttachedAndNoDuckChosen() async {
        let room = FakeRoomPostPort()
        await StageArtifactComposer.send(text: "make the title bigger", work: artifact, via: room)
        #expect(room.posts == [
            .init(text: "make the title bigger", attachments: 0, context: .init(kind: .artifact, path: "/p/design/hero.canvas", title: "hero.canvas"))
        ])
        // Nothing but the person's own words and the context went: no recipient, no Duck, no "To <Duck>" text.
        #expect(!room.posts[0].text.hasPrefix("@"))
    }

}
