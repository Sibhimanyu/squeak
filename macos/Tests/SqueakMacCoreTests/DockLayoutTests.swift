import Foundation
import Testing
import XCTest
@testable import SqueakMacCore

private struct SeededRNG: RandomNumberGenerator {
    var state: UInt64
    mutating func next() -> UInt64 {
        state &+= 0x9E3779B97F4A7C15
        var z = state
        z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
        z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
        return z ^ (z >> 31)
    }
}

final class DockLayoutTests: XCTestCase {
    private func assertInvariant(_ l: DockLayout, _ note: String = "", file: StaticString = #filePath, line: UInt = #line) {
        var all = DockZone.allCases.flatMap { l[$0].panels } + l.hidden
        all.sort { $0.rawValue < $1.rawValue }
        XCTAssertEqual(all, DockPanel.allCases.sorted { $0.rawValue < $1.rawValue }, note, file: file, line: line)
        for z in DockZone.allCases {
            if let s = l[z].selected { XCTAssertTrue(l[z].panels.contains(s), "\(z) \(note)", file: file, line: line) }
            if z != .centre && !l[z].panels.isEmpty { XCTAssertNotNil(l[z].selected, "\(z) \(note)", file: file, line: line) }
        }
    }

    func testThreadTabJoinsOldSavesBeforePond() throws {
        // An old save (no thread anywhere) that was the untouched default also gets Thread showing.
        let old = #"{"centre":{"panels":[]},"right":{"panels":["pond","code"],"selected":"pond"},"bottom":{"panels":["terminal"]},"hidden":[]}"#
        let a = try JSONDecoder().decode(DockLayout.self, from: Data(old.utf8))
        XCTAssertEqual(a.right.panels, [.thread, .pond, .code]); XCTAssertEqual(a.right.selected, .thread)
        // A customised arrangement keeps its own selection and order; Thread still arrives before Pond.
        let custom = #"{"centre":{"panels":[]},"right":{"panels":["code","pond"],"selected":"code"},"bottom":{"panels":["terminal"]},"hidden":[]}"#
        let b = try JSONDecoder().decode(DockLayout.self, from: Data(custom.utf8))
        XCTAssertEqual(b.right.panels, [.code, .thread, .pond]); XCTAssertEqual(b.right.selected, .code)
        // Pond was the selection and Code moved away: not the default, so it stays on Pond.
        let moved = #"{"centre":{"panels":[]},"right":{"panels":["pond"],"selected":"pond"},"bottom":{"panels":["terminal","code"]},"hidden":[]}"#
        let c = try JSONDecoder().decode(DockLayout.self, from: Data(moved.utf8))
        XCTAssertEqual(c.right.panels, [.thread, .pond]); XCTAssertEqual(c.right.selected, .pond)
        // A save with no right panels at all does not bring the inspector back: Thread waits in hidden.
        let none = #"{"centre":{"panels":[]},"right":{"panels":[]},"bottom":{"panels":["terminal"]},"hidden":["pond","code"]}"#
        let d = try JSONDecoder().decode(DockLayout.self, from: Data(none.utf8))
        XCTAssertTrue(d.right.panels.isEmpty); XCTAssertTrue(d.hidden.contains(.thread))
        // A save that already knows Thread (even closed) is left alone.
        let closed = #"{"centre":{"panels":[]},"right":{"panels":["pond","code"],"selected":"pond"},"bottom":{"panels":[]},"hidden":["thread","terminal"]}"#
        let e = try JSONDecoder().decode(DockLayout.self, from: Data(closed.utf8))
        XCTAssertEqual(e.right.panels, [.pond, .code]); XCTAssertEqual(e.hidden, [.thread, .terminal])
        for l in [a, b, c, d, e] { assertInvariant(l); XCTAssertEqual(l, l.normalized()) }
    }

    func testPondNeverDocksInTheCentre() {
        var l = DockLayout.standard
        l.move(.pond, to: .centre)
        XCTAssertEqual(l, DockLayout.standard)
        XCTAssertEqual(DockPanel.thread.title, "Duck")
        XCTAssertEqual(DockPanel.allCases.prefix(3), [.thread, .pond, .code])
        for w in DockWorkspaces.builtIns { XCTAssertEqual(w.saved.right.panels.first, .thread, w.name) }
    }

    func testMoveAcrossZonesSelectsAndFixesOldSelection() {
        var l = DockLayout.standard
        l.move(.thread, to: .centre)
        XCTAssertEqual(l.centre.panels, [.thread]); XCTAssertEqual(l.centre.selected, .thread)
        XCTAssertEqual(l.right.panels, [.pond, .code]); XCTAssertEqual(l.right.selected, .pond)
        l.move(.code, to: .bottom, before: .terminal)
        l.move(.pond, to: .bottom)
        XCTAssertEqual(l.bottom.panels, [.code, .terminal, .pond]); XCTAssertEqual(l.bottom.selected, .pond)
        XCTAssertFalse(l.bottom.collapsed)
        XCTAssertTrue(l.right.panels.isEmpty); XCTAssertNil(l.right.selected)
        assertInvariant(l)
    }

    func testMoveFallsToNextThenPrevious() {
        var l = DockLayout(right: DockZoneState(panels: [.pond, .code, .terminal], selected: .code))
        l.move(.code, to: .bottom)
        XCTAssertEqual(l.right.selected, .terminal)
        l = DockLayout(right: DockZoneState(panels: [.pond, .code, .terminal], selected: .terminal))
        l.move(.terminal, to: .bottom)
        XCTAssertEqual(l.right.selected, .code)
    }

    func testCloseAndShow() {
        var l = DockLayout.standard
        l.close(.code)
        XCTAssertEqual(l.hidden, [.code]); XCTAssertEqual(l.right.panels, [.thread, .pond])
        l.show(.code)
        XCTAssertEqual(l.right.panels, [.thread, .pond, .code]); XCTAssertEqual(l.right.selected, .code)
        XCTAssertTrue(l.hidden.isEmpty)
        l.select(.pond); l.setCollapsed(true, for: .right)
        l.show(.code)
        XCTAssertFalse(l.right.collapsed); XCTAssertEqual(l.right.selected, .code)
        l.close(.terminal); l.show(.terminal)
        XCTAssertEqual(l.bottom.panels, [.terminal])
        XCTAssertFalse(l.bottom.collapsed)
        assertInvariant(l)
    }

    func testMigrationCombos() {
        let a = DockLayout.migrated(codeView: true, terminalOpen: false, inspectorOpen: false, inspectorWidth: 0, terminalHeight: 0)
        XCTAssertEqual(a.right.selected, .code); XCTAssertTrue(a.bottom.collapsed)
        XCTAssertTrue(a.right.collapsed); XCTAssertNil(a.right.size); XCTAssertNil(a.bottom.size)
        let b = DockLayout.migrated(codeView: false, terminalOpen: true, inspectorOpen: true, inspectorWidth: 400, terminalHeight: 300)
        XCTAssertEqual(b.right.selected, .thread); XCTAssertFalse(b.bottom.collapsed)
        XCTAssertFalse(b.right.collapsed); XCTAssertEqual(b.right.size, 400); XCTAssertEqual(b.bottom.size, 300)
        let c = DockLayout.migrated(codeView: false, terminalOpen: true, inspectorOpen: true, inspectorWidth: 5000, terminalHeight: 1)
        XCTAssertEqual(c.right.size, 560); XCTAssertEqual(c.bottom.size, 120)
        for l in [a, b, c] { assertInvariant(l); XCTAssertEqual(l, l.normalized()) }
    }

    func testDecodeRepairsDuplicateMissingAndUnknown() throws {
        let json = """
        {"centre":{"panels":["pond","future"],"selected":"future"},
         "right":{"panels":["pond","code"],"selected":"terminal","size":9000},
         "bottom":{"panels":["code"],"collapsed":true},"hidden":["pond","mystery"]}
        """
        let l = try JSONDecoder().decode(DockLayout.self, from: Data(json.utf8))
        // The Pond panel never lives in the centre: an older save with it there gets it back on the right.
        XCTAssertTrue(l.centre.panels.isEmpty); XCTAssertNil(l.centre.selected)
        XCTAssertEqual(l.right.panels, [.thread, .code, .pond]); XCTAssertEqual(l.right.selected, .thread)
        XCTAssertEqual(l.right.size, 560)
        XCTAssertTrue(l.bottom.panels.isEmpty)
        XCTAssertEqual(l.hidden, [.terminal])
        assertInvariant(l)
        let empty = try JSONDecoder().decode(DockLayout.self, from: Data("{}".utf8))
        assertInvariant(empty)
        XCTAssertEqual(Set(empty.hidden), Set(DockPanel.allCases))
    }

    func testRoundTripAndStableEncoding() throws {
        let enc = JSONEncoder(); enc.outputFormatting = [.sortedKeys]
        var l = DockLayout.standard; l.move(.code, to: .centre); l.setSize(400, for: .right)
        let d = try enc.encode(l)
        XCTAssertEqual(try JSONDecoder().decode(DockLayout.self, from: d), l)
        XCTAssertEqual(try enc.encode(l), d)
    }

    func testRandomOperationsKeepInvariant() {
        var rng = SeededRNG(state: 42)
        var l = DockLayout.standard
        for i in 0..<500 {
            let p = DockPanel.allCases.randomElement(using: &rng)!
            let z = DockZone.allCases.randomElement(using: &rng)!
            switch Int.random(in: 0..<9, using: &rng) {
            case 0: l.move(p, to: z, before: Bool.random(using: &rng) ? DockPanel.allCases.randomElement(using: &rng) : nil)
            case 1: l.select(p)
            case 2: l.selectChats()
            case 3: l.close(p)
            case 4: l.show(p)
            case 5: l.toggle(p)
            case 6: l.setSize(Double.random(in: -50...2000, using: &rng), for: z)
            case 7: l.setCollapsed(Bool.random(using: &rng), for: z)
            default: l = l.normalized()
            }
            assertInvariant(l, "op \(i)")
        }
    }

    // MARK: Workspaces

    func testBuiltInsSurviveDecode() throws {
        var mine = DockLayout.standard; mine.close(.code)
        let json = """
        {"workspaces":[{"id":"review","name":"X","builtIn":true,"saved":{},"current":\(String(data: try JSONEncoder().encode(mine), encoding: .utf8)!)},
                       {"id":"mine","name":"Mine","builtIn":false,"saved":{},"current":{}}, 7],
         "activeID":"gone"}
        """
        let w = try JSONDecoder().decode(DockWorkspaces.self, from: Data(json.utf8))
        XCTAssertEqual(w.workspaces.map(\.id), ["default", "terminal", "review", "mine"])
        XCTAssertEqual(w.workspaces[2].name, "Review")
        XCTAssertEqual(w.workspaces[2].current, mine)
        XCTAssertEqual(w.workspaces[2].saved, DockWorkspaces.builtIns[2].saved)
        XCTAssertEqual(w.activeID, "default")
        let empty = try JSONDecoder().decode(DockWorkspaces.self, from: Data("{}".utf8))
        XCTAssertEqual(empty.workspaces.count, 3)
    }

    func testWorkspacesRoundTrip() throws {
        var w = DockWorkspaces()
        _ = w.saveNew(name: "Mine")
        let d = try JSONEncoder().encode(w)
        XCTAssertEqual(try JSONDecoder().decode(DockWorkspaces.self, from: d), w)
    }
}

@Suite struct DockDucklingsTests {
    let session = SessionKey(provider: "native", hostSessionId: "s1")
    func ref(_ id: String) -> DucklingRef { DucklingRef(session: session, taskId: id) }

    @Test func opensSelectsAndIsUnique() {
        var d = DockDucklings()
        let first = d.open(ref("a"), in: .right); let second = d.open(ref("b"), in: .right)
        #expect(first == .right && second == .right)
        #expect(d.selected[.right] == ref("b"))
        let again = d.open(ref("a"), in: .bottom)
        #expect(again == .right)   // already open: selected where it is, not duplicated
        #expect(d.selected[.right] == ref("a"))
        #expect(d.ducklings(in: .right).count == 2)
        #expect(d.ducklings(in: .bottom).isEmpty)
    }

    @Test func closeRestoresWhatTheZoneShowed() {
        var d = DockDucklings()
        d.open(ref("a"), in: .right, showing: .panel(.code))
        d.open(ref("b"), in: .right, showing: .panel(.pond))   // a duckling already covers the zone: memory stays Code
        let closedB = d.close(ref("b"))
        #expect(closedB == nil)           // another duckling takes over
        #expect(d.selected[.right] == ref("a"))
        let closedA = d.close(ref("a"))
        #expect(closedA == .panel(.code))
        #expect(!d.has(in: .right))
    }

}

final class DockFilesTests: XCTestCase {

    func testCloseFallsToNextThenPreviousThenNil() {
        var f = DockFiles()
        for p in ["/a", "/b", "/c"] { f.move(p, to: .right) }
        f.select("/b"); f.close("/b")
        XCTAssertEqual(f.selected[.right], "/c")
        f.close("/c")
        XCTAssertEqual(f.selected[.right], "/a")
        f.close("/a")
        XCTAssertNil(f.selected[.right])
        XCTAssertTrue(f.files(in: .right).isEmpty)
    }

}

final class DockPresentationTests: XCTestCase {

    func testClosingInspectorFoldsBottomUnderIt() {
        var l = DockLayout.standard
        l.bottom.collapsed = false; l.bottom.size = 320
        XCTAssertFalse(l.right.collapsed)
        l.toggleRight()
        XCTAssertTrue(l.right.collapsed)
        XCTAssertTrue(l.bottom.collapsed)
        XCTAssertEqual(l.bottom.size, 320)
        l.toggleRight()
        XCTAssertFalse(l.bottom.collapsed)
        XCTAssertEqual(l.bottom.size, 320)
    }

}

final class DockTerminalsTests: XCTestCase {
    private let a = UUID(), b = UUID(), c = UUID()

    func testSyncPlacesNewShellsInHomeAndPrunesGoneOnes() {
        var t = DockTerminals()
        t.sync(live: [a, b], home: .bottom)
        XCTAssertEqual(t.terminals(in: .bottom), [a, b])
        t.move(c, to: .right)  // unknown to the registry: pruned
        t.sync(live: [a, b], home: .bottom)
        XCTAssertEqual(t.terminals(in: .right), [])
        t.sync(live: [b], home: .bottom)
        XCTAssertEqual(t.terminals(in: .bottom), [b])
        XCTAssertEqual(t.pruned(keeping: []).placed.values.flatMap { $0 }, [])
    }

    func testPayloadRoundTripThroughString() {
        for item in [DockItem.terminal(a), .file("/p/q.swift"), .panel(.code)] {
            XCTAssertEqual(DockItemPayload.decode(DockItemPayload.encode(item)), item)
        }
        XCTAssertTrue(DockItemPayload.encode(.terminal(a)).hasPrefix("squeak-dock-terminal:"))
        XCTAssertNil(DockItemPayload.decode("squeak-dock-terminal:not-a-uuid"))
    }

}

@Suite struct DockThreadsTests {
    @Test func aThreadIsInOnePlace() {
        var t = DockThreads()
        t.move("a", to: .right)
        t.move("a", to: .bottom)
        #expect(t.zone(of: "a") == .bottom)
        #expect(t.threads(in: .right).isEmpty)
        #expect(t.threads(in: .bottom) == ["a"])
        t.move("a", to: .centre)
        #expect(!t.isDocked("a"))
        #expect(!t.has(in: .bottom))
    }

}

@Suite struct DragScopeTests {
    static let strips: [DragTarget] = [.centreStrip, .rightStrip, .bottomStrip, .edgeStrip(.right), .edgeStrip(.bottom)]

    @Test func fileTokenOnlyGoesToTheFileTree() {
        for t in Self.strips + [.pondList] { #expect(!DragScope.allows(.fileToken, on: t)) }
        #expect(DragScope.allows(.fileToken, on: .fileTree))
    }

}

@Suite struct DragPayloadFallbackTests {
    static let items: [DockItem] = [.thread("claude:abc"), .panel(.pond), .terminal(UUID()), .file("/tmp/a.txt")]

    @Test func ordinaryTextIsNeverAccepted() {
        #expect(DragKind.sniff("hello") == nil)
        for t in [DragTarget.centreStrip, .pondList, .fileTree] { #expect(DragKind.accepted("hello", on: t) == nil) }
    }

}
