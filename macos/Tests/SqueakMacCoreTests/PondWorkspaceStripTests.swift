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

    @Test func tabsAreTheItemsInOrderAndNothingElse() {
        let strip = PondWorkspaceStrip(items: [file, diff], current: diff)
        #expect(strip.tabs().map(\.item) == [file, diff])
        #expect(strip.currentItem == diff)
        #expect(!strip.isEmpty)
        #expect(PondWorkspaceStrip(items: [], current: nil).isEmpty)
    }

    @Test func aShownItemOpensInTheBackgroundEvenIfAlreadyOpen() {
        var store = TabStore()
        store.openPondItem(file, in: pond)
        store.openPondItem(diff, in: pond, focus: false)
        store.openPondItem(diff, in: pond, focus: false)
        #expect(store.pondItems(pond) == [file, diff])
        #expect(store.currentPondItem(pond) == file)
        store.openPondItem(artifact, in: "project-2", focus: false)
        #expect(store.pondItems("project-2") == [artifact])
        #expect(store.currentPondItem("project-2") == nil)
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

    @Test func closeCurrentDoesNothingWhenAPondPageIsShowing() {
        var store = TabStore()
        store.openPondItem(file, in: pond, focus: false)
        let closedFromPage = store.closeCurrentPondItem(in: pond)
        #expect(!closedFromPage)
        #expect(store.pondItems(pond) == [file])
        store.openPondItem(file, in: pond)
        let closedFromItem = store.closeCurrentPondItem(in: pond)
        #expect(closedFromItem)
        #expect(store.pondItems(pond).isEmpty)
    }

    @Test func aSavedDuckTabIsIgnoredAndItemsOpenedBeforeItStayKept() throws {
        let suite = "PondWorkspaceMigration-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var store = TabStore()
        store.openPondItem(file, in: pond, focus: false)
        store.save(pond: pond, to: defaults)
        // An older build also saved a Duck tab under the same Pond key.
        let saved = try #require(defaults.data(forKey: TabStore.defaultsKey(pond)))
        var json = try #require(JSONSerialization.jsonObject(with: saved) as? [String: Any])
        json["tabs"] = [["kind": "duck", "id": "D"]]
        defaults.set(try JSONSerialization.data(withJSONObject: json), forKey: TabStore.defaultsKey(pond))

        store = TabStore(restoring: defaults)
        #expect(store.tabs(pond).isEmpty)
        #expect(store.pondItems(pond) == [file])
    }

    @Test func persistenceSharesThePondKeyAndKeepsClassicTabsIndependent() throws {
        let suite = "PondWorkspaceStripTests-\(UUID())"
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        var classic = TabStore()
        classic.openPreview(.file("legacy.md"), in: pond)
        classic.save(pond: pond, to: defaults)

        var store = TabStore(restoring: defaults)
        #expect(store.pondItems(pond).isEmpty)
        store.openPondItem(file, in: pond)
        store.openPondItem(.notebook, in: pond)
        store.openPondItem(artifact, in: "project-2", focus: false)
        store.openPondItem(diff, in: "")
        store.save(pond: pond, to: defaults)
        store.save(pond: "project-2", to: defaults)

        #expect(defaults.data(forKey: "tabs.pond.project-1") != nil)
        let restored = TabStore(restoring: defaults)
        #expect(restored.pondItems(pond) == [file, .notebook])
        #expect(restored.currentPondItem(pond) == .notebook)
        #expect(restored.pondItems("project-2") == [artifact])
        #expect(restored.pondItems("").isEmpty)
        #expect(restored.previewTab(pond) == .file("legacy.md"))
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

    @Test func overflowFadesTheHiddenEdgesOnly() {
        #expect(!PondStripOverflow(contentStart: 0, contentEnd: 80, viewport: 100).isOverflowing)
        let start = PondStripOverflow(contentStart: 0, contentEnd: 180, viewport: 100)
        #expect(!start.leading && start.trailing)
        let end = PondStripOverflow(contentStart: -80, contentEnd: 100, viewport: 100)
        #expect(end.leading && !end.trailing)
        let middle = PondStripOverflow(contentStart: -40, contentEnd: 140, viewport: 100)
        #expect(middle.leading && middle.trailing)
    }

    @Test func itemIdentitiesIncludeTheSourceAndKeepFileAndDiffDistinct() {
        #expect(file != .pondFile(root: "/other-stream", path: "Sources/A.swift"))
        #expect(file.fileSource?.root == "/stream")
        #expect(file.fileSource?.path == "Sources/A.swift")
        #expect(diff != .diff(session: "chat-b", path: "Sources/A.swift"))
        #expect(diff.diffSource?.path == "Sources/A.swift")
        #expect(review.diffSource?.session == "chat-a")
        #expect(review.diffSource?.path == nil)
        #expect(file != diff)
    }
}
