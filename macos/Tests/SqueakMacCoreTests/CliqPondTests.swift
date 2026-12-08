import Foundation
import Testing
@testable import SqueakMacCore

// The Cliq add-on on a Pond's rail. `Fixtures/cliq-pond/*.json` are written by the daemon's own test (`src/cliq/pond-view.test.ts`,
// `UPDATE_FIXTURES=1`, never by hand), so the shape cannot drift. The Mac draws what the daemon says and decides nothing.

private func fixture(_ name: String) throws -> CliqPondView {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "cliq-pond"))
    return try JSONDecoder().decode(CliqPondView.self, from: Data(contentsOf: url))
}

@Suite struct CliqPondViewTests {
    @Test func setupNotDoneIsItsOwnScreen() throws {
        let v = try fixture("setup-not-done")
        #expect(!v.setupDone && !v.linked)
        #expect(CliqPondScreen(v) == .setupNeeded)
    }

    @Test func notLinkedOffersToBringThePondIn() throws {
        let v = try fixture("not-linked")
        #expect(v.setupDone && !v.linked && v.channelName == nil && v.openUrl == nil && v.status.isEmpty)
        #expect(CliqPondScreen(v) == .notLinked)
    }

    @Test func linkedCarriesTheChannelStatusRowsAndQueue() throws {
        let v = try fixture("linked")
        #expect(CliqPondScreen(v) == .linked)
        #expect(v.channelName == "squeakpond1")
        #expect(v.openUrl == "https://cliq.zoho.in/channels/squeakpond1")
        #expect(v.botInChannel && v.threadsOn == true && !v.paused)
        #expect(v.waitingToSend == 2)
        #expect(v.lastSyncAt == Date(timeIntervalSince1970: 1_796_722_200))
        #expect(v.status.map(\.id) == ["bot", "threads", "queue"])
        // The words come from the daemon; a row that is not ok carries its fix.
        let queue = try #require(v.status.last)
        #expect(queue.label == "2 waiting to send" && !queue.ok && queue.fix != nil)
        #expect(v.status.first?.ok == true)
    }

    @Test func pausedStaysLinked() throws {
        let v = try fixture("paused")
        #expect(v.linked && v.paused)
        #expect(CliqPondScreen(v) == .linked)
    }

    @Test func aFailedLinkCarriesTheDaemonsSentence() throws {
        let v = try fixture("error")
        #expect(!v.linked)
        #expect(v.error == "Cliq could not be reached. Press Check.")
        #expect(CliqPondScreen(v) == .notLinked)
    }

    @Test func anOddAnswerNeverBreaksTheRead() throws {
        let v = try JSONDecoder().decode(CliqPondView.self, from: Data(#"{"linked":"yes","status":[{"id":3},{"id":"a","label":"A","ok":true}],"people":[{"via":1}]}"#.utf8))
        #expect(!v.linked)
        #expect(v.status.map(\.id) == ["", "a"])
        #expect(v.people.map(\.via) == ["cliq"])
    }
}

@Suite struct RailAddonTests {
    @Test func theStateListsAddonsAndAnUnreadableOneIsDropped() throws {
        let json = #"{"railAddons":[{"id":"cliq","title":"Cliq","ready":false},{"title":"no id"},{"id":"x","ponds":["p1"]}]}"#
        let state = try JSONDecoder().decode(DaemonState.self, from: Data(json.utf8))
        #expect(state.railAddons.map(\.id) == ["cliq", "x"])
        #expect(state.railAddons.first?.ready == false)
        #expect(state.railAddons.last?.title == "x")
        #expect(try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[]}"#.utf8)).railAddons.isEmpty)
    }

    @Test func aPondRailGetsOnlyTheAddonsListedForIt() {
        let all = [DaemonRailAddon(id: "cliq", title: "Cliq"), DaemonRailAddon(id: "x", title: "X", ponds: ["p1"])]
        #expect(DaemonRailAddon.ids(all, pondId: "p1") == ["cliq", "x"])
        #expect(DaemonRailAddon.ids(all, pondId: "p2") == ["cliq"])
        #expect(DaemonRailAddon.ids(all, pondId: nil) == ["cliq"])
    }

    @Test func addonsFollowTheBuiltInToolsOnAPondPageOnly() {
        let pond = RailTool.shown(pondScope: true, addons: ["cliq"])
        #expect(pond == RailTool.shown(pondScope: true) + [.cliq])
        #expect(pond.last == .cliq)
        // A Duck's rail never shows an add-on, and the built-in list is unchanged.
        #expect(RailTool.shown(pondScope: false, addons: ["cliq"]) == RailTool.shown)
        #expect(!RailTool.shown.contains(.cliq))
        #expect(RailTool.shown(pondScope: true, addons: []) == RailTool.shown(pondScope: true))
    }

    @Test func anUnknownOrBuiltInIdIsSkippedAndNoneRepeats() {
        #expect(RailTool.shown(pondScope: true, addons: ["nope", "files", "cliq", "cliq"]) == RailTool.shown(pondScope: true) + [.cliq])
        #expect(RailTool.addon(id: "cliq") == .cliq && RailTool.addon(id: "files") == nil)
    }

    @Test func theAddonOpensAPopoutThatExpandsAndFitsTheRail() {
        #expect(RailTool.cliq.opens == .popout && RailTool.cliq.canExpand && !RailTool.cliq.hasPreview)
        #expect(RailTool.cliq.title == "Cliq")
        #expect(RailMetrics.fits(icons: RailTool.shown(pondScope: true, addons: ["cliq"]).count, windowHeight: 620))
    }
}

@MainActor @Suite struct CliqPondModelTests {
    final class Fake: CliqPondAPI, @unchecked Sendable {
        var view = CliqPondView(pondId: "p1", setupDone: true)
        var reads = 0
        var calls: [String] = []
        var fail = false
        var gone = false
        func cliqPond(pondId: String) async throws -> CliqPondView? { reads += 1; return gone ? nil : view }
        func cliqPondLink(pondId: String) async throws -> CliqPondView? {
            calls.append("link")
            if fail { throw URLError(.cannotConnectToHost) }
            view = CliqPondView(pondId: pondId, setupDone: true, linked: true, channelName: "squeakp1")
            return view
        }
        func cliqPondPause(pondId: String, paused: Bool) async throws -> CliqPondView? {
            calls.append("pause \(paused)"); view.paused = paused; return view
        }
        func cliqPondUnlink(pondId: String) async throws -> CliqPondView? {
            calls.append("unlink"); view = CliqPondView(pondId: pondId, setupDone: true); return view
        }
        func cliqPondRepair(pondId: String) async throws -> CliqPondView? {
            calls.append("repair")
            view.status = view.status.map { CliqPondView.Row(id: $0.id, label: $0.label, ok: true) }
            return view
        }
    }

    @Test func loadsTheViewAndFollowsTheActions() async {
        let api = Fake()
        let m = CliqPondModel(api: api, pondId: "p1")
        await m.load()
        #expect(m.view?.linked == false)
        await m.link()
        #expect(m.view?.linked == true && m.view?.channelName == "squeakp1")
        await m.setPaused(true)
        #expect(m.view?.paused == true)
        await m.unlink()
        #expect(m.view?.linked == false)
        #expect(api.calls == ["link", "pause true", "unlink"])
    }

    @Test func aRowTheDaemonCanFixOffersFixAndRepairAnswersTheNewView() async {
        let api = Fake()
        api.view.status = [CliqPondView.Row(id: "bot", label: "Squeak bot is in the channel", ok: false, fix: "x", repair: true)]
        let m = CliqPondModel(api: api, pondId: "p1")
        await m.load()
        #expect(m.view?.status.first?.repair == true)
        await m.repair()
        #expect(api.calls == ["repair"])
        #expect(m.view?.status.first?.ok == true)
    }

    @Test func theChannelTitleIsDecodedBesideCliqsUniqueName() throws {
        let v = try JSONDecoder().decode(CliqPondView.self, from: Data(#"{"channelName":"squeakstutalkj","channelTitle":"Squeak StuTalk"}"#.utf8))
        #expect(v.channelName == "squeakstutalkj" && v.channelTitle == "Squeak StuTalk")
    }

    @Test func repairDecodesFromTheDaemon() throws {
        let v = try JSONDecoder().decode(CliqPondView.self, from: Data(#"{"status":[{"id":"bot","label":"B","ok":false,"fix":"f","repair":true},{"id":"queue","label":"Q","ok":true}]}"#.utf8))
        #expect(v.status.map(\.repair) == [true, false])
    }

    @Test func anUnreachableDaemonOnAnActionSaysSoAndKeepsTheLastView() async {
        let api = Fake()
        let m = CliqPondModel(api: api, pondId: "p1")
        await m.load()
        api.fail = true
        await m.link()
        #expect(m.notice == CliqPondWords.unreachable)
        #expect(m.view?.linked == false)
        api.fail = false
        await m.link()
        #expect(m.notice == nil)
    }

    @Test func aDaemonWithoutTheRoutesIsOutdated() async {
        let api = Fake()
        api.gone = true
        let m = CliqPondModel(api: api, pondId: "p1")
        await m.load()
        #expect(m.outdated && m.view == nil)
    }

    @Test func pollingStopsWhenItsTaskIsCancelled() async throws {
        let api = Fake()
        let m = CliqPondModel(api: api, pondId: "p1")
        let task = Task { await m.run() }
        try await Task.sleep(for: .milliseconds(100))
        task.cancel()
        await task.value
        let reads = api.reads
        #expect(reads >= 1)
        try await Task.sleep(for: .milliseconds(100))
        #expect(api.reads == reads)
    }
}
