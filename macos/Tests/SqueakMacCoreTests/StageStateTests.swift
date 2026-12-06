import Testing

@testable import SqueakMacCore

@Suite struct StageStateTests {
    private let art = StageWork.artifact(pond: "p", path: "/a/shot.png")
    private let diff = StageWork.changes(session: "s1", path: "src/a.ts", stream: nil)

    private func opened(origin: StageOrigin = .room, duck: String? = "duck-1") -> StageState {
        var s = StageState()
        s.open(art, origin: origin, duck: duck)
        s.settle()
        return s
    }

    @Test func opensAnimatingFirstThenLoads() {
        var s = StageState()
        #expect(!s.isOpen && !s.showsLayer)
        let r1 = s.open(art, origin: .room, duck: "d")
        #expect(r1 == .opened)
        #expect(s.phase == .opening && s.isOpen && !s.loadsWork)
        s.settle()
        #expect(s.phase == .open && s.loadsWork && s.work == art)
    }

    @Test func closeReturnsTheOriginForEveryOrigin() {
        for origin in [StageOrigin.room, .zoom(sessionKey: "k"), .dashboard, .chat(sessionKey: "c")] {
            var s = opened(origin: origin)
            let r2 = s.escape()
            #expect(r2 == .closed(origin))
            #expect(s.phase == .closing && !s.isOpen && s.showsLayer && s.work == art)
            s.settle()
            #expect(s.phase == .idle && s.work == nil && s.origin == nil)
        }
    }

    @Test func aZoomOriginReZoomsThatDuck() {
        var s = opened(origin: .zoom(sessionKey: "pip"))
        let r3 = s.close()
        #expect(r3 == .zoom(sessionKey: "pip"))
    }

    @Test func openingWhileOpenReplacesTheWorkAndKeepsTheFirstOrigin() {
        var s = opened(origin: .zoom(sessionKey: "pip"))
        let r4 = s.open(diff, origin: .dashboard, duck: "duck-2")
        #expect(r4 == .replaced)
        #expect(s.work == diff && s.origin == .zoom(sessionKey: "pip") && s.duckSessionKey == "duck-2")
        let r5 = s.close()
        #expect(r5 == .zoom(sessionKey: "pip"))
    }

    @Test func aReplacingOpenWithNoDuckKeepsTheDuck() {
        var s = opened(duck: "duck-1")
        s.open(diff, origin: .room, duck: nil)
        #expect(s.duckSessionKey == "duck-1")
    }

    @Test func openingAfterCloseStartsFresh() {
        var s = opened(origin: .room)
        s.close()
        s.settle()
        s.open(diff, origin: .dashboard, duck: nil)
        #expect(s.origin == .dashboard && s.phase == .opening && s.duckSessionKey == nil)
    }

    @Test func escapeWithNothingOpenIsNothing() {
        var s = StageState()
        let r6 = s.escape()
        #expect(r6 == .nothing)
        var closing = opened()
        closing.close()
        let r7 = closing.escape()
        #expect(r7 == .nothing)
    }

    // MARK: Drawer

    @Test func drawerOpensAndClosesWithItsKeys() {
        var s = opened()
        let r8 = s.openDrawer()
        #expect(r8 && s.drawerIsOpen)
        let r9 = s.closeDrawer()
        #expect(r9 && !s.drawerIsOpen)
        let r10 = s.closeDrawer()
        #expect(!r10)
    }

    @Test func noDuckMeansNoDrawer() {
        var s = opened(duck: nil)
        let r11 = s.openDrawer()
        #expect(!r11)
        var down = StageState()
        let r12 = down.openDrawer()
        #expect(!r12)
    }

    @Test func escapeClosesTheDrawerBeforeTheStage() {
        var s = opened(origin: .zoom(sessionKey: "k"))
        s.openDrawer()
        #expect(s.escapeState == .drawerOpen)
        let r13 = s.escape()
        #expect(r13 == .closedDrawer)
        #expect(s.isOpen && s.escapeState == .open)
        let r14 = s.escape()
        #expect(r14 == .closed(.zoom(sessionKey: "k")))
    }

    @Test func closingTheStageClosesItsDrawer() {
        var s = opened()
        s.openDrawer()
        s.close()
        #expect(s.drawer == .closed)
    }

    @Test func drawerFractionIsFortyFivePercent() {
        #expect(StageDrawer.fraction == 0.45)
        #expect(StageDrawer.open.restingFraction == 0.45 && StageDrawer.closed.restingFraction == 0)
    }

    @Test func dragThresholds() {
        let h = 1000.0
        let t = StageDrawer.dragThreshold * h
        #expect(StageDrawer.closed.dragEnded(translation: -(t + 1), height: h) == .open)
        #expect(StageDrawer.closed.dragEnded(translation: -(t - 1), height: h) == .closed)
        #expect(StageDrawer.closed.dragEnded(translation: 400, height: h) == .closed)
        #expect(StageDrawer.open.dragEnded(translation: t + 1, height: h) == .closed)
        #expect(StageDrawer.open.dragEnded(translation: t - 1, height: h) == .open)
        #expect(StageDrawer.open.dragEnded(translation: -400, height: h) == .open)
        #expect(StageDrawer.closed.dragEnded(translation: -900, height: 0) == .closed)
    }

    @Test func theBarFollowsTheFinger() {
        let h = 1000.0
        #expect(StageDrawer.closed.liveFraction(dragging: -200, height: h) == 0.2)
        #expect(StageDrawer.closed.liveFraction(dragging: -900, height: h) == StageDrawer.fraction)
        #expect(StageDrawer.closed.liveFraction(dragging: 300, height: h) == 0)
        #expect(abs(StageDrawer.open.liveFraction(dragging: 100, height: h) - 0.35) < 1e-9)
        #expect(StageDrawer.open.liveFraction(dragging: 0, height: h) == StageDrawer.fraction)
    }

    @Test func aDragEndedOnTheStageMovesTheDrawer() {
        var s = opened()
        s.dragEnded(translation: -300, height: 1000)
        #expect(s.drawerIsOpen)
        s.dragEnded(translation: 300, height: 1000)
        #expect(!s.drawerIsOpen)
    }

    @Test func losingTheDuckClosesTheDrawer() {
        var s = opened()
        s.openDrawer()
        s.setDuck(nil)
        #expect(!s.drawerIsOpen)
    }

    // MARK: Kinds

    @Test func switchKindGoesBackToTheLastWorkOfThatKind() {
        var s = opened()
        s.open(diff, origin: .room, duck: nil)
        let r15 = s.switchKind(.artifact)
        #expect(r15)
        #expect(s.work == art)
        let r16 = s.switchKind(.changes)
        #expect(r16)
        #expect(s.work == diff)
    }

    @Test func switchKindWithNoMemoryOpensTheToolsList() {
        var s = opened()
        s.switchKind(.changes)
        #expect(s.work == .tool(.changes))
        s.switchKind(.file)
        #expect(s.work == .tool(.files))
        s.switchKind(.tool)
        #expect(s.work == .tool(.terminal))
    }

    @Test func aToolListDoesNotReplaceTheRememberedItem() {
        var s = opened()
        s.switchKind(.changes)
        s.open(diff, origin: .room, duck: nil)
        s.switchKind(.artifact)
        s.switchKind(.changes)
        #expect(s.work == diff)
    }

    @Test func switchToolMapsTheRailIcons() {
        var s = opened()
        s.switchTool(.notebook)
        #expect(s.work == .tool(.notebook))
        s.switchTool(.artifacts)
        #expect(s.work == art)
        s.switchTool(.files)
        #expect(s.work == .tool(.files))
    }

    @Test func memorySurvivesAClose() {
        var s = opened()
        s.close()
        s.settle()
        s.open(.tool(.terminal), origin: .room, duck: nil)
        s.switchKind(.artifact)
        #expect(s.work == art)
    }

    @Test func switchingNeedsTheStageUp() {
        var s = StageState()
        let r17 = s.switchKind(.changes)
        #expect(!r17)
        #expect(s.work == nil)
    }

    @Test func dismissLeavesAtOnce() {
        var s = opened()
        s.openDrawer()
        s.dismiss()
        #expect(s.phase == .idle && s.work == nil && s.drawer == .closed)
    }

    // MARK: Words

    @Test func workKindsAndStableIds() {
        #expect(art.kind == .artifact && diff.kind == .changes && StageWork.file(root: "r", path: "p").kind == .file)
        #expect(StageWork.tool(.terminal).kind == .tool)
        #expect(art.id == StageWork.artifact(pond: "p", path: "/a/shot.png").id)
        #expect(art.id != StageWork.artifact(pond: "p", path: "/a/other.png").id)
        #expect(StageWork.changes(session: "s", path: nil, stream: nil).id != StageWork.changes(session: "s", path: "x", stream: nil).id)
    }

    @Test func tabItemRoundTrip() {
        let stream = TabStream(workspaceId: "w", branch: "b")
        let works: [StageWork] = [
            art, diff, .changes(session: "s", path: nil, stream: stream), .file(root: "/r", path: "a/b.txt"),
            .tool(.terminal), .tool(.files), .tool(.notebook),
        ]
        for w in works {
            let item = try! #require(w.tabItem)
            #expect(StageWork(item) == w, "\(w)")
        }
        #expect(StageWork.tool(.tasks).tabItem == nil)
        #expect(StageWork(TabItem.task("t")) == nil)
    }

    @Test func escapeRuleAsksTheStageBeforeThePage() {
        func step(_ stage: EscapeRule.Stage, _ page: EscapeRule.Page) -> EscapeStep {
            EscapeRule.step(overlayOpen: false, page: page, turnRunning: false, stage: stage)
        }
        #expect(step(.drawerOpen, .roomZoomed) == .closeStageDrawer)
        #expect(step(.open, .roomZoomed) == .closeStage)
        #expect(step(.closed, .roomZoomed) == .unzoom)
        #expect(EscapeRule.step(overlayOpen: true, page: .room, turnRunning: false, stage: .open) == .nothing)
    }

    @Test func stageShortcutsAreRegistered() {
        #expect(ShortcutRegistry.keycap(.stageChatOpen) == "\u{2318}\u{2191}")
        #expect(ShortcutRegistry.keycap(.stageChatClose) == "\u{2318}\u{2193}")
        #expect(ShortcutRegistry.duplicates().isEmpty)
    }

    @Test func perfIntervalExists() {
        #expect(PerfSignpost.Interval.stageOpen.rawValue == "stage.open")
    }
}
