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

    @Test func aFailedLinkCarriesTheDaemonsSentence() throws {
        let v = try fixture("error")
        #expect(!v.linked)
        #expect(v.error == "Cliq could not be reached. Press Check.")
        #expect(CliqPondScreen(v) == .notLinked)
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

@Suite struct CliqDecodeMergedTests {
    @Test func readsTimesWithAndWithoutFractionalSeconds() {
        #expect(CliqLinkedAccounts.when("2026-12-08T10:00:00.000Z") != "2026-12-08T10:00:00.000Z")
        #expect(CliqLinkedAccounts.when("2026-12-08T10:00:00Z") != "2026-12-08T10:00:00Z")
        #expect(CliqLinkedAccounts.when("not a time") == "not a time")
    }

    @Test func aSparseMirrorAnswerDecodesToEmptyNotAnError() throws {
        let view = try JSONDecoder().decode(CliqMirrorView.self, from: Data("{}".utf8))
        #expect(view.steps.isEmpty && view.bindings.isEmpty && view.ponds.isEmpty && view.lastCheck == nil && view.mirrorRunning)
    }
}
