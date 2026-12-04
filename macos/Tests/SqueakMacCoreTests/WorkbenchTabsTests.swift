import Foundation
import SqueakMacCore
import Testing

/// The strip is the daemon's open Ducks (its order) followed by the Mac's local items. Tables: daemon list x local items x current.
@Suite struct WorkbenchTabsTests {
    private let file = TabItem.pondFile(root: "/r", path: "A.swift")
    private let diff = TabItem.diff(session: "s", path: "A.swift")
    private let canvas = TabItem.artifact(pond: "p", path: "/a/Poster.html")

    private func duck(_ id: String, open: Bool = true, openedAt: Int64? = nil, active: Int64? = nil) -> PondDuck {
        PondDuck(id: id, name: id.uppercased(), isOpen: open, currentSessionId: "s-\(id)", lastActiveAt: active, openedAt: openedAt)
    }
    private func ids(_ ducks: [PondDuck], items: [TabItem] = [], overlay: WorkbenchTabs.Overlay = .init(), place: DuckRowPlace = .room) -> [TabItem] {
        var roster = RoomRoster.roster(ducks)
        roster.open = roster.open.filter { !overlay.hides($0.id) }
        return PondWorkspaceStrip(roster: roster, place: place, items: items, current: nil).tabs().map(\.item)
    }

    @Test func ducksFollowTheDaemonsOpenOrderThenItems() {
        let ducks = [duck("a", openedAt: 300, active: 1), duck("b", openedAt: 100, active: 9), duck("c", openedAt: 200, active: 5)]
        #expect(ids(ducks, items: [file, diff]) == [.duck("b"), .duck("c"), .duck("a"), file, diff])
    }

    @Test func activityNeverMovesATab() {
        let before = ids([duck("a", openedAt: 1, active: 5), duck("b", openedAt: 2, active: 9)])
        let after = ids([duck("a", openedAt: 1, active: 99), duck("b", openedAt: 2, active: 9)])
        #expect(before == [.duck("a"), .duck("b")] && after == before)
    }

    @Test func aClosedDuckHasNoTabUnlessItsChatIsShowing() {
        let ducks = [duck("a", openedAt: 1), duck("z", open: false, openedAt: 2)]
        #expect(ids(ducks) == [.duck("a")])
        #expect(ids(ducks, place: .chat(sessionId: "s-z", duckId: "z")) == [.duck("a"), .duck("z")])
    }

    @Test func aDuckThatWakesAppearsAtItsDaemonPosition() {
        let asleep = [duck("a", openedAt: 10), duck("b", open: false, openedAt: 5), duck("c", openedAt: 30)]
        #expect(ids(asleep) == [.duck("a"), .duck("c")])
        // The daemon re-opens b: it is stamped with a new openedAt, so it lands on the right.
        let awake = [duck("a", openedAt: 10), duck("b", openedAt: 40), duck("c", openedAt: 30)]
        #expect(ids(awake) == [.duck("a"), .duck("c"), .duck("b")])
    }

    @Test func aClosedDucksTabDisappearsOnTheNextState() {
        let open = [duck("a", openedAt: 1), duck("b", openedAt: 2)]
        let closed = [duck("a", openedAt: 1), duck("b", open: false, openedAt: 2)]
        #expect(ids(open) == [.duck("a"), .duck("b")])
        #expect(ids(closed) == [.duck("a")])
    }

    @Test func localItemsPersistAcrossStateRefreshes() {
        var store = TabStore()
        store.openPondItem(file, in: "p")
        store.openPondItem(diff, in: "p")
        let first = ids([duck("a", openedAt: 1)], items: store.pondItems("p"))
        let second = ids([duck("a", openedAt: 1), duck("b", openedAt: 2)], items: store.pondItems("p"))
        let third = ids([], items: store.pondItems("p"))
        #expect(first == [.duck("a"), file, diff])
        #expect(second == [.duck("a"), .duck("b"), file, diff])
        #expect(third == [file, diff])
    }

    @Test func aDucklingSitsNextToItsParentAndOrphansFollowTheDucks() {
        let kid = TabItem.duckling(session: "s-b", task: "t1", parentDuck: "b")
        let orphan = TabItem.duckling(session: "s-x", task: "t2", parentDuck: "gone")
        let ducks = [duck("a", openedAt: 1), duck("b", openedAt: 2), duck("c", openedAt: 3)]
        #expect(ids(ducks, items: [file, orphan, kid]) == [.duck("a"), .duck("b"), kid, .duck("c"), orphan, file])
    }

    @Test func theOverlayHidesOnlyUntilTheDaemonAnswers() {
        var o = WorkbenchTabs.Overlay()
        let roster = RoomRoster.roster([duck("a", openedAt: 1), duck("b", openedAt: 2)]).open
        o.closeRequested("b")
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a"])
        o.reconcile(open: ["a", "b"])                       // daemon still says b is Open: stays hidden
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a"])
        o.reconcile(open: ["a"])                            // daemon says Closed: the hint is spent
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a", "b"])   // if it opens again it shows at once
        o.closeRequested("a"); o.cancel("a")                // the close failed
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a", "b"])
    }

    @Test func aDuckThatWokeAfterTheCloseWasAnsweredShowsAgain() {
        var o = WorkbenchTabs.Overlay()
        let roster = RoomRoster.roster([duck("a", openedAt: 1), duck("b", openedAt: 2)]).open
        o.closeRequested("b")
        o.answered("b")
        o.reconcile(open: ["a", "b"])                       // closed then woken before the Mac saw it Closed
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a", "b"])
    }

    @Test func aReadBeforeTheAnswerKeepsTheTabHidden() {
        var o = WorkbenchTabs.Overlay()
        let roster = RoomRoster.roster([duck("a", openedAt: 1), duck("b", openedAt: 2)]).open
        o.closeRequested("b")
        o.reconcile(open: ["a", "b"])
        o.reconcile(open: ["a", "b"])
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a"])
    }

    @Test func anAnsweredCloseThenClosedSpendsTheHintSoALaterOpenShows() {
        var o = WorkbenchTabs.Overlay()
        let roster = RoomRoster.roster([duck("a", openedAt: 1), duck("b", openedAt: 2)]).open
        o.closeRequested("b")
        o.answered("b")
        o.reconcile(open: ["a"])
        #expect(WorkbenchTabs.duckIds(open: [roster[0]], overlay: o) == ["a"])
        #expect(o.isEmpty)
        o.reconcile(open: ["a", "b"])                       // opened later: nothing hides it
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a", "b"])
    }

    @Test func aFailedCloseShowsTheTab() {
        var o = WorkbenchTabs.Overlay()
        let roster = RoomRoster.roster([duck("a", openedAt: 1)]).open
        o.closeRequested("a")
        o.cancel("a")
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a"])
    }

    @Test func aHintNeverOutlivesItsLifetime() {
        var o = WorkbenchTabs.Overlay()
        let t0 = Date(timeIntervalSince1970: 1000)
        o.closeRequested("a", now: t0)
        #expect(o.hides("a", now: t0 + 5))
        #expect(!o.hides("a", now: t0 + WorkbenchTabs.Overlay.lifetime + 1))   // no answer ever came
        o.reconcile(open: ["a"], now: t0 + WorkbenchTabs.Overlay.lifetime + 1)
        #expect(o.isEmpty)
    }

    @Test func theOverlayNeverReordersOrAdds() {
        var o = WorkbenchTabs.Overlay()
        o.closeRequested("ghost")
        let roster = RoomRoster.roster([duck("b", openedAt: 2), duck("a", openedAt: 1)]).open
        #expect(WorkbenchTabs.duckIds(open: roster, overlay: o) == ["a", "b"])
    }

    @Test func closingTheCurrentTabFallsToTheRightThenLeftNeighbour() {
        #expect(WorkbenchTabs.neighbour(of: "b", in: ["a", "b", "c"]) == "c")
        #expect(WorkbenchTabs.neighbour(of: "c", in: ["a", "b", "c"]) == "b")
        #expect(WorkbenchTabs.neighbour(of: "a", in: ["a"]) == nil)
        #expect(WorkbenchTabs.neighbour(of: "z", in: ["a"]) == nil)
    }

    @Test func settleKeepsTheCurrentTabOrMovesToASurvivingNeighbour() {
        let before: [TabItem] = [.duck("a"), .duck("b"), file, diff]
        #expect(WorkbenchTabs.settle(current: file, before: before, after: before) == file)
        #expect(WorkbenchTabs.settle(current: .duck("b"), before: before, after: [.duck("a"), file, diff]) == file)
        #expect(WorkbenchTabs.settle(current: diff, before: before, after: [.duck("a"), .duck("b"), file]) == file)
        #expect(WorkbenchTabs.settle(current: .duck("a"), before: before, after: []) == nil)
        #expect(WorkbenchTabs.settle(current: nil, before: before, after: before) == nil)
        #expect(WorkbenchTabs.settle(current: canvas, before: before, after: before) == nil)   // never was a tab
    }

    @Test func closableFlagsFollowIdlenessAndKind() {
        let roster = RoomRoster.roster([duck("a", openedAt: 1), duck("b", openedAt: 2)])
        let busy = ChatStatus(working: true, busy: true, recent: true)
        let tabs = PondWorkspaceStrip(roster: roster, place: .room, items: [file], current: nil)
            .tabs(status: { $0.id == "a" ? busy : nil })
        #expect(tabs.map(\.closable) == [false, true, true])
    }

    @Test func pruneNamesOnlyGoneLocalItemsNeverADuck() {
        let gone = WorkbenchTabs.prune([.duck("a"), file, diff, canvas], exists: { $0 == diff })
        #expect(gone == [file, canvas])
    }

    @Test func aSavedDuckEntryNeverEntersTheLocalList() {
        var store = TabStore()
        store.open(.duck("a"), in: "p")
        store.openPondItem(.duck("a"), in: "p")
        #expect(store.tabs("p").isEmpty && store.pondItems("p").isEmpty)
    }
}
