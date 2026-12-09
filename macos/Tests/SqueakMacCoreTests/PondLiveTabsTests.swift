import Foundation
import SqueakMacCore
import Testing

@Suite struct PondLiveTabsTests {
    private let diff = TabItem.diff(session: "chat-a", path: "A.swift")
    private let file = TabItem.pondFile(root: "/r", path: "B.swift")
    private let art = TabItem.artifact(pond: "p", path: "/x/Poster.html")

    @Test func firstReadingIsABaselineNotAnUpdate() {
        var live = PondLiveTabs()
        live.observe(diff, .present(stamp: "M/1/0"), viewing: false)
        #expect(!live.isUpdated(diff))
    }

    @Test func changeMarksAPillYouAreNotOnUntilYouVisit() {
        var live = PondLiveTabs()
        live.observe(file, .present(stamp: "1"), viewing: false)
        live.observe(file, .present(stamp: "2"), viewing: false)
        #expect(live.isUpdated(file))
        live.observe(file, .present(stamp: "2"), viewing: false)
        #expect(live.isUpdated(file))
        live.visit(file)
        #expect(!live.isUpdated(file))
    }

    @Test func changeOnTheTabYouAreViewingIsNotMarked() {
        var live = PondLiveTabs()
        live.observe(file, .present(stamp: "1"), viewing: true)
        live.observe(file, .present(stamp: "2"), viewing: true)
        #expect(!live.isUpdated(file))
        live.observe(file, .present(stamp: "3"), viewing: false)
        #expect(live.isUpdated(file))
        live.observe(file, .present(stamp: "3"), viewing: true)
        #expect(!live.isUpdated(file))
    }

    @Test func goneNeedsTwoReadingsAndNeverMarksUpdated() {
        var live = PondLiveTabs()
        live.observe(file, .present(stamp: "1"), viewing: false)
        live.observe(file, .gone(.fileRemoved), viewing: false)
        #expect(live.goneState(file) == nil)
        live.observe(file, .present(stamp: "1"), viewing: false)  // saved: back
        live.observe(file, .gone(.fileRemoved), viewing: false)
        #expect(live.goneState(file) == nil)
        live.observe(file, .gone(.fileRemoved), viewing: false)
        #expect(live.goneState(file) == .fileRemoved)
        #expect(!live.isUpdated(file))
    }

}
