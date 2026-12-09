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

    @Test func closingOnlyChangesItemsAndFallsBackToTheNearestItemOrPage() {
        var store = TabStore()
        store.openPondItem(file, in: pond)
        store.openPondItem(diff, in: pond)
        store.openPondItem(artifact, in: pond)
        let closedUnknown = store.closePondItem(.file("never-opened"), in: pond)
        let closedFile = store.closePondItem(file, in: pond)
        #expect(!closedUnknown)
        #expect(closedFile)
        #expect(store.currentPondItem(pond) == artifact)
        let closedArtifact = store.closePondItem(artifact, in: pond)
        #expect(closedArtifact)
        #expect(store.currentPondItem(pond) == diff)
        let closedDiff = store.closePondItem(diff, in: pond)
        #expect(closedDiff)
        #expect(store.currentPondItem(pond) == nil)
        #expect(store.tabs(pond).isEmpty)   // the classic list is separate
        #expect(store.current(pond) == nil)
    }

    @Test func controlTabStepsOverItemsAndWraps() {
        let strip = PondWorkspaceStrip(items: [file, diff, review], current: diff)
        #expect(strip.step(by: 1) == review)
        #expect(strip.step(by: -1) == file)
        #expect(PondWorkspaceStrip(items: [file, diff, review], current: review).step(by: 1) == file)
        #expect(PondWorkspaceStrip(items: [file, diff, review], current: file).step(by: -1) == review)
        // From the page (no item showing): the first or last item.
        let page = PondWorkspaceStrip(items: [file, diff], current: nil)
        #expect(page.step(by: 1) == file)
        #expect(page.step(by: -1) == diff)
        #expect(PondWorkspaceStrip(items: [], current: nil).step(by: 1) == nil)
    }

}
