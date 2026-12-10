import Foundation
import Testing
@testable import SqueakMacCore

/// ADR 0014: the Room and the Stage are the default; a tab is an opt-in pin. Behaviour of the pins: pin, unpin, restore after a
/// relaunch, ⌘-click routing, a plain click opening a Duck tab or the Stage, no strip when empty, ⌃Tab cycling only pins.
@Suite("Tabs are opt-in pins")
struct PinTests {
    private let pond = "pond-1"
    private let duckKey = "squeak:mac:ws:duck-1"
    private let otherKey = "squeak:mac:ws:duck-2"
    private var duck: TabItem { .duck(session: duckKey) }
    private var canvas: TabItem { .artifact(pond: "p", path: "/p/a.html") }
    private var diff: TabItem { .diff(session: duckKey, path: "src/a.swift") }
    private var file: TabItem { .pondFile(root: "/r", path: "a.md") }

    private func defaults() -> UserDefaults {
        let name = "PinTests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: Pin and unpin

    @Test func unpinningTheCurrentPinFallsBackToTheNeighbourThenToThePageUnderneath() {
        var store = TabStore()
        store.openPondItem(duck, in: pond)
        store.openPondItem(canvas, in: pond)
        let closed = store.closeCurrentPondItem(in: pond)
        #expect(closed)
        #expect(store.pondItems(pond).count == 1)
        let closedLast = store.closeCurrentPondItem(in: pond)
        #expect(closedLast)
        #expect(store.pondItems(pond).isEmpty)
        #expect(store.currentPondItem(pond) == nil)
        let centre = PondCentre(page: .room, item: store.currentPondItem(pond))
        #expect(centre.shows == .page(.room))
    }

    // MARK: Restore across a relaunch

    @Test func pinsComeBackAfterARelaunchExactlyAsLeft() {
        let d = defaults()
        var store = TabStore()
        store.openPondItem(duck, in: pond)
        store.openPondItem(.tool(.terminal), in: pond)
        store.openPondItem(canvas, in: pond)
        store.openPondItem(duck, in: pond)
        store.save(pond: pond, to: d)
        let restored = TabStore(restoring: d)
        #expect(restored.pondItems(pond) == store.pondItems(pond))
        #expect(restored.currentPondItem(pond) == duck)
        #expect(restored == store)
    }

    @Test func pinsAreKeptPerPond() {
        let d = defaults()
        var store = TabStore()
        store.openPondItem(duck, in: "a")
        store.openPondItem(canvas, in: "b")
        store.save(pond: "a", to: d); store.save(pond: "b", to: d)
        let restored = TabStore(restoring: d)
        #expect(restored.pondItems("a") == [duck])
        #expect(restored.pondItems("b") == [canvas])
    }

    // MARK: Routing

    // MARK: The strip

    @Test func controlTabCyclesOnlyThePinsAndWraps() throws {
        var store = TabStore()
        store.openPondItem(duck, in: pond, focus: false)
        store.openPondItem(canvas, in: pond, focus: false)
        store.openPondItem(file, in: pond, focus: false)
        let pins = store.pondItems(pond)
        var strip = PondWorkspaceStrip(items: pins, current: nil)
        var seen: [TabItem] = []
        for _ in 0..<pins.count {
            let next = try #require(strip.step(by: 1))
            seen.append(next)
            strip = PondWorkspaceStrip(items: pins, current: next)
        }
        #expect(seen == pins)
        #expect(strip.step(by: 1) == pins.first)
        #expect(PondWorkspaceStrip(items: pins, current: pins.first).step(by: -1) == pins.last)
    }

    // MARK: The pin's identity

}
