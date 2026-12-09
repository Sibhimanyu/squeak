import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct TabStoreTests {
    /// File tabs: the store owns no Duck tabs (the daemon's Open Ducks are the Duck tabs).
    private let a = TabItem.file("/a"), b = TabItem.file("/b"), c = TabItem.file("/c")
    private func defaults() -> UserDefaults {
        let name = "TabStoreTests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: No seeding

    @Test func openingOneThingOpensExactlyThatOneTab() {
        var store = TabStore()
        store.open(a, in: "pond")
        #expect(store.tabs("pond") == [a])
        #expect(store.current("pond") == a)
        #expect(store.tabs("other").isEmpty)
    }

    // MARK: Identity

    /// Two Ponds can share a repo or folder name; each is its own project id and keeps its own list.
    @Test func twoPondsWithTheSameNameKeepSeparateLists() {
        let d = defaults()
        var store = TabStore()
        store.open(a, in: "project-1")
        store.open(b, in: "project-2")
        store.open(.file("/f"), in: "project-2")
        #expect(store.tabs("project-1") == [a])
        #expect(store.tabs("project-2") == [b, .file("/f")])
        store.save(pond: "project-1", to: d); store.save(pond: "project-2", to: d)
        let back = TabStore(restoring: d)
        #expect(back.tabs("project-1") == [a])
        #expect(back.tabs("project-2") == [b, .file("/f")])
    }

    // MARK: Open / switch / insert after current

    @Test func openingWhatIsAlreadyOpenSwitchesToItNeverADuplicate() {
        var store = TabStore()
        store.open(a, in: "p"); store.open(b, in: "p")
        store.open(a, in: "p")
        #expect(store.tabs("p") == [a, b])
        #expect(store.current("p") == a)
    }

    // MARK: Close

    @Test func closingChangesOnlyTheListAndMovesCurrentToTheRightNeighbour() {
        var store = TabStore()
        store.open(a, in: "p"); store.open(b, in: "p"); store.open(c, in: "p")
        store.select(b, in: "p")
        let r2 = store.close(b, in: "p")
        #expect(r2 == c)
        #expect(store.tabs("p") == [a, c])
        let r3 = store.close(c, in: "p")
        #expect(r3 == a)
        let r4 = store.close(a, in: "p")
        #expect(r4 == nil)
        #expect(store.tabs("p").isEmpty)
        #expect(store.current("p") == nil)
    }

    // MARK: Move

    @Test func moveUsesTheTabDropLanding() {
        var store = TabStore()
        store.open(a, in: "p"); store.open(b, in: "p"); store.open(c, in: "p")
        let r5 = store.move(a, to: .init(anchor: c, side: .after), in: "p")
        #expect(r5)
        #expect(store.tabs("p") == [b, c, a])
        let again = store.move(a, to: .init(anchor: c, side: .after), in: "p")   // already there
        #expect(!again)
        let r6 = store.move(a, to: .init(anchor: .file("/gone"), side: .before), in: "p")
        #expect(!r6)
    }

    // MARK: Preview

    @Test func aSingleClickedFileTakesThePreviewSlotAndPinningKeepsIt() {
        var store = TabStore()
        store.open(a, in: "p")
        let r7 = store.openPreview(.file("x"), in: "p")
        #expect(r7 == nil)
        let r8 = store.openPreview(.file("y"), in: "p")
        #expect(r8 == .file("x"))
        #expect(store.tabs("p") == [a, .file("y")])
        let r9 = store.pin(.file("y"), in: "p")
        #expect(r9)
        let r10 = store.openPreview(.file("z"), in: "p")
        #expect(r10 == nil)
        #expect(store.tabs("p") == [a, .file("y"), .file("z")])
    }

    // MARK: A Duck is never a tab

    /// A saved Duck tab (an old `tabs.pond.<id>` key) does not come back, while the saved file tab does.
    @Test func aSavedDuckTabDoesNotComeBackAndTheFileDoes() {
        let d = defaults()
        let old = #"{"tabs":[{"kind":"duck","id":"C"},{"kind":"file","id":"/f"},{"kind":"duck","id":"A"}],"current":{"kind":"duck","id":"C"},"preview":{"kind":"duck","id":"C"}}"#
        d.set(Data(old.utf8), forKey: TabStore.defaultsKey("p"))
        let store = TabStore(restoring: d)
        #expect(store.tabs("p") == [.file("/f")])
        #expect(store.current("p") == nil)
        #expect(store.previewTab("p") == nil)
    }

    // MARK: A tab whose thing is gone closes itself

    // MARK: Persistence

    @Test func eachPondSavesUnderItsOwnKeyAndRestoresExactlyAsLeft() {
        let d = defaults()
        var store = TabStore()
        store.open(a, in: "one"); store.open(.file("/f"), in: "one"); store.select(a, in: "one")
        store.open(b, in: "two")
        store.save(pond: "one", to: d)
        store.save(pond: "two", to: d)
        #expect(d.data(forKey: TabStore.defaultsKey("one")) != nil)
        #expect(d.data(forKey: TabStore.defaultsKey("two")) != nil)
        let back = TabStore(restoring: d)
        #expect(back == store)
        #expect(back.tabs("one") == [a, .file("/f")])
        #expect(back.current("one") == a)
        #expect(back.tabs("two") == [b])
    }

    // MARK: Old keys

}

@Suite struct StripPlanTests {
    private func key(_ id: String) -> SessionKey { SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: id) }

    @Test func composeInAWorkspaceKeepsTheStripWithThePlaceholderSelected() {
        let a = key("a"), b = key("b")
        let plan = StripPlan.plan(location: .compose(.newThread, pond: "p", workspace: "w"), previous: a.stringValue,
                                  threads: [a.stringValue, b.stringValue])
        #expect(plan.entries == [.thread(a.stringValue), .placeholder, .thread(b.stringValue)])
        #expect(plan.selected == .placeholder)
    }

}
