import Foundation
import Testing
@testable import SqueakMacCore

/// ADR 0014: the Room and the Stage are the default; a tab is an opt-in pin. Behaviour of the pins: pin, unpin, restore after a
/// relaunch, ⌘-click routing, a plain click still zooming or opening the Stage, no strip when empty, ⌃Tab cycling only pins.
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

    @Test func anythingCanBePinned() {
        var store = TabStore()
        let items: [TabItem] = [duck, .tool(.terminal), .notebook, canvas, diff, file]
        for item in items { store.openPondItem(item, in: pond) }
        #expect(Set(store.pondItems(pond)) == Set(items))
        #expect(store.currentPondItem(pond) == file)
    }

    @Test func pinningTheSameThingTwiceKeepsOnePinAndSelectsIt() {
        var store = TabStore()
        store.openPondItem(duck, in: pond)
        store.openPondItem(canvas, in: pond)
        store.openPondItem(duck, in: pond)
        #expect(store.pondItems(pond).filter { $0 == duck }.count == 1)
        #expect(store.currentPondItem(pond) == duck)
    }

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

    @Test func unpinningAPinThatIsNotCurrentKeepsTheCurrentOne() {
        var store = TabStore()
        store.openPondItem(duck, in: pond)
        store.openPondItem(canvas, in: pond)
        store.closePondItem(duck, in: pond)
        #expect(store.pondItems(pond) == [canvas])
        #expect(store.currentPondItem(pond) == canvas)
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

    @Test func aDuckTabSavedWithNoChatKeyIsDroppedAndTheRestKept() {
        let d = defaults()
        let old = #"{"workspaceItems":{"tabs":[{"kind":"duck","id":"A"},{"kind":"notebook","id":"notebook"}],"current":{"kind":"duck","id":"A"}}}"#
        d.set(Data(old.utf8), forKey: TabStore.defaultsKey(pond))
        let restored = TabStore(restoring: d)
        #expect(restored.pondItems(pond) == [.notebook])
        #expect(restored.currentPondItem(pond) == nil)
    }

    // MARK: Routing

    @Test func aCommandClickPinsEverything() {
        for item in [duck, canvas, diff, file, .notebook, .tool(.terminal)] {
            #expect(PinRoute.forClick(command: true, item: item) == .pin)
        }
    }

    @Test func aPlainClickStillZoomsADuck() {
        #expect(PinRoute.forClick(command: false, item: duck) == .zoomDuck)
    }

    @Test func aPlainClickStillOpensTheStageForCanvasDiffAndFile() {
        for item in [canvas, diff, file, .reviewAll(session: duckKey)] {
            #expect(PinRoute.forClick(command: false, item: item) == .stage)
            #expect(StageRouting.entry(.navigatorItem(item), context: StageContext()) != nil)
        }
    }

    @Test func aPlainClickNeverPinsAnythingThatHasAStageOrAZoom() {
        for item in [duck, canvas, diff, file] { #expect(PinRoute.forClick(command: false, item: item) != .pin) }
        // The Stage never takes a Duck pin: a Duck chat is no Stage work.
        #expect(StageRouting.entry(.navigatorItem(duck), context: StageContext()) == nil)
        #expect(StageWork(duck) == nil)
    }

    @Test func onlyAClickOnADuckPinsItAndOnlyWithCommand() {
        #expect(PinRoute.duckPin(command: true, entry: "sidebarRow", session: duckKey) == duck)
        #expect(PinRoute.duckPin(command: false, entry: "sidebarRow", session: duckKey) == nil)
        // A restore, back/forward or a keyboard step is not a click: ⌘ held there does nothing.
        for entry: DuckOpenEntry in ["restore", "backForward", "select", "stepWorkspace", "needsYouNext"] {
            #expect(PinRoute.duckPin(command: true, entry: entry, session: duckKey) == nil)
        }
    }

    // MARK: The strip

    @Test func noPinsMeansNoStrip() {
        let strip = PondWorkspaceStrip(items: TabStore().pondItems(pond), current: nil)
        #expect(strip.isEmpty)
        #expect(strip.tabs().isEmpty)
        #expect(strip.step(by: 1) == nil && strip.step(by: -1) == nil)
    }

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

    @Test func aDuckPinHoldsTheChatKey() {
        #expect(duck.duckSession == duckKey)
        #expect(canvas.duckSession == nil)
        #expect(duck != .duck(session: otherKey))
    }
}
