import Foundation
import Testing
@testable import SqueakMacCore

private final class FakeMirrorAPI: CliqMirrorAPI, @unchecked Sendable {
    var view: CliqMirrorView? = CliqMirrorView()
    var check: CliqMirrorView.Check? = CliqMirrorView.Check(at: "t", ok: true, message: "The handler answered.")
    var bind: CliqMirrorOutcome? = CliqMirrorOutcome(ok: true, message: "Channel squeakalpha created.")
    var unbind: CliqMirrorOutcome? = CliqMirrorOutcome(ok: true, message: "Stopped mirroring.")
    var fail = false
    var calls: [String] = []

    func cliqMirror() async throws -> CliqMirrorView? { calls.append("view"); if fail { throw AdapterError.daemonDown }; return view }
    func cliqMirrorCheck() async throws -> CliqMirrorView.Check? { calls.append("check"); if fail { throw AdapterError.daemonDown }; return check }
    func cliqMirrorBind(pondId: String) async throws -> CliqMirrorOutcome? { calls.append("bind \(pondId)"); if fail { throw AdapterError.daemonDown }; return bind }
    func cliqMirrorUnbind(pondId: String) async throws -> CliqMirrorOutcome? { calls.append("unbind \(pondId)"); if fail { throw AdapterError.daemonDown }; return unbind }
}

@Suite("Room in Cliq")
struct CliqMirrorTests {
    private let json = Data("""
    {"steps":[
      {"id":"webhook","title":"Squeak's bot","detail":"Saved.","done":true,"copies":[]},
      {"id":"handlers","title":"Paste the two handlers","detail":"Paste each.","done":false,
       "copies":[{"label":"Handler 1","where":"Bots","value":"code1"},{"label":"Handler 2","value":"code2"}]}],
     "connection":{"name":"squeakmirror","scopes":["Channels.CREATE"]},
     "bindings":[{"pondId":"p2","pondName":"beta","channelName":"squeakbeta","chatId":"CT_2","since":"2026-12-07T12:01:00.000Z","botInChannel":true},
                 {"pondId":"p1","pondName":"alpha","channelName":"squeakalpha","chatId":"CT_1","since":"2026-12-07T12:00:00.000Z","botInChannel":false}],
     "ponds":[{"pondId":"p3","pondName":"gamma"}],
     "lastCheck":{"at":"2026-12-07T12:02:00.000Z","ok":false,"message":"Cliq returned 500."},
     "mirrorRunning":false,"note":"Restart Squeak."}
    """.utf8)

    @Test func decodesTheDaemonsViewAsSent() throws {
        let view = try JSONDecoder().decode(CliqMirrorView.self, from: json)
        #expect(view.steps.map(\.id) == ["webhook", "handlers"])
        #expect(view.steps[0].done && !view.steps[1].done)
        #expect(view.steps[1].copies.map(\.label) == ["Handler 1", "Handler 2"])
        #expect(view.steps[1].copies[0].where == "Bots" && view.steps[1].copies[1].where == nil)
        // Order is the daemon's (newest first); the client does not re-sort.
        #expect(view.bindings.map(\.pondId) == ["p2", "p1"])
        #expect(view.bindings[0].botInChannel && !view.bindings[1].botInChannel)
        #expect(view.ponds.map(\.pondName) == ["gamma"])
        #expect(view.lastCheck == CliqMirrorView.Check(at: "2026-12-07T12:02:00.000Z", ok: false, message: "Cliq returned 500."))
        #expect(!view.mirrorRunning && view.note == "Restart Squeak.")
    }

    @Test func aSparseAnswerDecodesToEmptyNotAnError() throws {
        let view = try JSONDecoder().decode(CliqMirrorView.self, from: Data("{}".utf8))
        #expect(view.steps.isEmpty && view.bindings.isEmpty && view.ponds.isEmpty && view.lastCheck == nil && view.mirrorRunning)
    }

    @Test func outcomeShowsTheDaemonsSentence() throws {
        let ok = try JSONDecoder().decode(CliqMirrorOutcome.self, from: Data(#"{"ok":true,"message":"Channel x created.","channelName":"x"}"#.utf8))
        #expect(ok.text == "Channel x created.")
        let no = try JSONDecoder().decode(CliqMirrorOutcome.self, from: Data(#"{"ok":false,"reason":"That Pond is linked already."}"#.utf8))
        #expect(!no.ok && no.text == "That Pond is linked already.")
    }

    @Test func sinceLabelIsADayAndMonth() {
        let utc = TimeZone(identifier: "UTC")!
        #expect(CliqMirrorPage.sinceLabel("2026-12-07T12:01:00.000Z", timeZone: utc) == "Linked 7 Dec")
        #expect(CliqMirrorPage.sinceLabel("2026-12-07T12:01:00Z", timeZone: utc) == "Linked 7 Dec")
        #expect(CliqMirrorPage.sinceLabel("garbage") == "")
    }

    @Test func pageFollowsTheAnswer() {
        #expect(CliqMirrorPage.page(nil, outdated: true) == .outdated)
        #expect(CliqMirrorPage.page(nil, outdated: false) == .loading)
        #expect(CliqMirrorPage.page(CliqMirrorView(), outdated: false) == .ready)
    }

    @MainActor @Test func loadHoldsTheViewAndAnOlderDaemonIsSaidOnce() async throws {
        let api = FakeMirrorAPI()
        api.view = try JSONDecoder().decode(CliqMirrorView.self, from: json)
        let m = CliqMirrorModel(api: api)
        #expect(m.page == .loading)
        await m.load()
        #expect(m.page == .ready && m.view?.ponds.count == 1)
        api.view = nil
        await m.load()
        #expect(m.page == .outdated)
    }

    @MainActor @Test func linkShowsTheDaemonsSentenceThenReloads() async {
        let api = FakeMirrorAPI()
        let m = CliqMirrorModel(api: api)
        await m.link("p1")
        #expect(m.notice == "Channel squeakalpha created.")
        #expect(api.calls == ["bind p1", "view"])
        #expect(m.working == nil)
    }

    @MainActor @Test func unlinkAndCheckReloadToo() async {
        let api = FakeMirrorAPI()
        let m = CliqMirrorModel(api: api)
        await m.unlink("p1")
        #expect(m.notice == "Stopped mirroring.")
        await m.check()
        #expect(api.calls == ["unbind p1", "view", "check", "view"])
        #expect(!m.checking)
    }

    @MainActor @Test func aDaemonThatIsAwayGivesAPlainNoticeAndKeepsTheLastView() async {
        let api = FakeMirrorAPI()
        let m = CliqMirrorModel(api: api)
        await m.load()
        api.fail = true
        await m.link("p1")
        #expect(m.notice == "Squeak couldn't be reached. Try again in a moment.")
        #expect(m.view != nil && m.working == nil)
        await m.check()
        #expect(m.notice == "Squeak couldn't be reached. Try again in a moment." && !m.checking)
    }
}
