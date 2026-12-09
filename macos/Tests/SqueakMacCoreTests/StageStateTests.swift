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

    // MARK: Words

}
