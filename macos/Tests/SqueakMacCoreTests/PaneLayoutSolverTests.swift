import Testing
@testable import SqueakMacCore

@Suite("Layout solver")
struct PaneLayoutSolverTests {
    typealias P = PaneLayoutSolver.Pane
    let side = { (shown: Bool, w: Double) in P(shown: shown, preferred: w, range: PaneWidths.sidebarRange) }
    let right = { (shown: Bool, w: Double) in P(shown: shown, preferred: w, range: PaneWidths.inspectorRange) }

    private func check(_ r: PaneLayoutSolver.Result, _ window: Double) {
        #expect(r.sidebar + r.centre + r.right <= window + 0.001)
    }

    @Test func panesSumExactlyToTheWindow() {
        for sideShown in [true, false] { for rightShown in [true, false] {
            let minW = PaneLayoutSolver.minimumWindowWidth(sidebarShown: sideShown, rightShown: rightShown)
            for w in stride(from: minW, through: 2600, by: 37.5) {
                let r = PaneLayoutSolver.solve(window: w, sidebar: side(sideShown, 270), right: right(rightShown, 900))
                #expect(abs(r.sidebar + r.centre + r.right - w) < 0.0001)
                if !sideShown { #expect(r.sidebar == 0 && !r.sidebarShown) }
                if !rightShown { #expect(r.right == 0 && !r.rightShown) }
            }
        } }
        let dash = PaneLayoutSolver.solve(window: 1512, sidebar: side(true, 270), right: right(false, 900))
        #expect(dash.sidebar == 270 && dash.right == 0 && dash.centre == 1242)
    }
    @Test func ownersCase() {
        let r = PaneLayoutSolver.solve(window: 1512, sidebar: side(true, 270), right: right(true, 900))
        check(r, 1512)
        #expect(r.centre >= PaneWidths.centreMin)
        #expect(r.right == 560 && r.sidebar == 270)
    }
    @Test func rightYieldsFirstThenSidebar() {
        let r = PaneLayoutSolver.solve(window: 960, sidebar: side(true, 360), right: right(true, 560))
        check(r, 960)
        #expect(r.right == 280 && r.sidebar == 260 && r.centre == 420)
        let t = PaneLayoutSolver.solve(window: 900, sidebar: side(true, 360), right: right(true, 560))
        #expect(t.sidebar == 200 && t.right == 280 && t.centre == 420)
    }
    @Test func restoredOversizedValues() {
        for w in stride(from: 0.0, through: 3000, by: 37) {
            let r = PaneLayoutSolver.solve(window: w, sidebar: side(true, 5000), right: right(true, 9000))
            check(r, w)
            #expect(r.sidebar <= 360 && r.right <= 560)
        }
        let n = PaneLayoutSolver.solve(window: 1400, sidebar: side(true, .nan), right: right(true, -4))
        check(n, 1400)
    }
    @Test func hiddenZonesTakeNothing() {
        let r = PaneLayoutSolver.solve(window: 1200, sidebar: side(false, 300), right: right(false, 500))
        #expect(r.sidebar == 0 && r.right == 0 && r.centre == 1200)
    }
}

@Suite("Tab strip fit")
struct TabStripFitTests {
}
