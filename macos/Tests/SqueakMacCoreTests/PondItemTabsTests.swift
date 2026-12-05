import Foundation
import Testing

@testable import SqueakMacCore

/// Item tabs (an artifact, a file, a diff, the Notebook) over the Pond's own page, with no Duck in the strip: a Duck is shown
/// zoomed in the Room, never as a tab. Core level: the store, the strip and the centre are what the views draw.
@Suite struct PondItemTabsTests {
    let pond = "pond-1"
    let canvas = TabItem.artifact(pond: "pond-1", path: "/p/canvas.html")
    let report = TabItem.artifact(pond: "pond-1", path: "/p/report.html")

    private func strip(_ store: TabStore) -> PondWorkspaceStrip {
        PondWorkspaceStrip(items: store.pondItems(pond), current: store.currentPondItem(pond))
    }

    @Test func anArtifactOpensAndShowsOverThePondPageWithNoDuckInTheStrip() {
        var store = TabStore()
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: pond, live: nav.centre(pond: pond))
        store.openPondItem(canvas, in: pond)

        let s = strip(store)
        #expect(s.tabs().map(\.item) == [canvas])
        #expect(s.currentItem == canvas)
        #expect(s.tabs().allSatisfy { $0.item.kind != .task })

        // It shows over the remembered page (the Room), which stays the page underneath.
        let centre = nav.centre(pond: pond, item: store.currentPondItem(pond))
        #expect(centre.shows == .item(canvas))
        #expect(centre.page == .room)
        #expect(centre.selectedTab == canvas)
    }

    @Test func controlTabStepsBetweenTwoItemsAndWraps() {
        var store = TabStore()
        store.openPondItem(canvas, in: pond)
        store.openPondItem(report, in: pond)
        // The newest opens after the current one; the current is the report.
        #expect(store.pondItems(pond) == [canvas, report])
        #expect(strip(store).step(by: 1) == canvas)       // wraps past the end
        #expect(strip(store).step(by: -1) == canvas)      // back one from the report
        store.openPondItem(canvas, in: pond)               // select the canvas again
        #expect(strip(store).step(by: 1) == report)
        #expect(strip(store).step(by: -1) == report)       // wraps past the start
    }

    @Test func controlTabFromThePageOpensTheFirstOrLastItem() {
        var store = TabStore()
        store.openPondItem(canvas, in: pond)
        store.openPondItem(report, in: pond)
        store.deselectPondItem(in: pond)
        #expect(strip(store).currentItem == nil)
        #expect(strip(store).step(by: 1) == canvas)
        #expect(strip(store).step(by: -1) == report)
        #expect(PondWorkspaceStrip(items: [], current: nil).step(by: 1) == nil)
    }

    @Test func closingTheCurrentItemShowsTheNeighbourThenThePage() {
        var store = TabStore()
        var nav = PondNavigation()
        _ = nav.send(.switchTo(.room), pond: pond, live: nav.centre(pond: pond))
        store.openPondItem(canvas, in: pond)
        store.openPondItem(report, in: pond)
        store.closePondItem(report, in: pond)
        #expect(store.currentPondItem(pond) == canvas)
        store.closePondItem(canvas, in: pond)
        #expect(store.currentPondItem(pond) == nil)
        // Nothing left: the page underneath, never a Duck.
        #expect(nav.centre(pond: pond, item: store.currentPondItem(pond)).shows == .page(.room))
    }

    @Test func aDuckOrDucklingEntrySavedByAnOlderVersionIsDroppedAndTheRestKept() throws {
        let saved = """
        {"tabs":[{"kind":"duck","id":"mithu"},{"kind":"file","id":"a.md"},{"kind":"duckling","id":"s-t","parentDuck":"mithu"}],
         "current":{"kind":"duck","id":"mithu"},
         "workspaceItems":{"tabs":[{"kind":"duckling","id":"x"},{"kind":"notebook","id":"notebook"}],"current":{"kind":"duckling","id":"x"}}}
        """
        let defaults = try #require(UserDefaults(suiteName: "PondItemTabsTests.\(UUID().uuidString)"))
        defaults.set(Data(saved.utf8), forKey: TabStore.defaultsKey(pond))
        let store = TabStore(restoring: defaults)
        #expect(store.tabs(pond) == [.file("a.md")])
        #expect(store.current(pond) == nil)
        #expect(store.pondItems(pond) == [TabItem.notebook])
        #expect(store.currentPondItem(pond) == nil)
    }

    @Test func theKindsAreItemsOnly() {
        let kinds = Set(["file", "artifact", "diff", "reviewAll", "notebook", "tool", "task"])
        for kind in ["duck", "duckling"] {
            #expect(!kinds.contains(kind))
            #expect(TabItem.Kind(rawValue: kind) == nil)
        }
        for kind in kinds { #expect(TabItem.Kind(rawValue: kind) != nil) }
    }
}
