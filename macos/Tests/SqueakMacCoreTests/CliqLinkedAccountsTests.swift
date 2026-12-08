import Foundation
import Testing
@testable import SqueakMacCore

private final class FakeLinksAPI: CliqLinksAPI, @unchecked Sendable {
    var view: CliqLinkedAccounts? = CliqLinkedAccounts(enabled: true)
    var unlink: CliqMirrorOutcome? = CliqMirrorOutcome(ok: true)
    var fail = false
    var calls: [String] = []

    func cliqLinkedAccounts() async throws -> CliqLinkedAccounts? {
        calls.append("view")
        if fail { throw AdapterError.daemonDown }
        return view
    }
    func cliqUnlink(id: String) async throws -> CliqMirrorOutcome? {
        calls.append("unlink \(id)")
        if fail { throw AdapterError.daemonDown }
        view = CliqLinkedAccounts(enabled: true)
        return unlink
    }
}

@Suite("Linked accounts")
struct CliqLinkedAccountsTests {
    private let json = Data("""
    {"enabled":true,
     "links":[{"id":"L1","name":"Sam","where":"Zoho organisation 60001, in","how":"Signed in to Squeak, then confirmed in Cliq","at":"2026-12-08T10:00:00.000Z"}],
     "history":[{"at":"2026-12-08T10:00:00.000Z","text":"Sam was linked"}],
     "note":"Squeak's cloud could not be asked just now."}
    """.utf8)

    @Test func decodesTheDaemonsSentencesAsSent() throws {
        let v = try JSONDecoder().decode(CliqLinkedAccounts.self, from: json)
        #expect(v.enabled)
        #expect(v.links.map(\.name) == ["Sam"])
        #expect(v.links[0].where == "Zoho organisation 60001, in")
        #expect(v.links[0].how == "Signed in to Squeak, then confirmed in Cliq")
        #expect(v.history.map(\.text) == ["Sam was linked"])
        #expect(v.note == "Squeak's cloud could not be asked just now.")
    }

    @Test func aMissingFieldIsEmptyNotAFailure() throws {
        let v = try JSONDecoder().decode(CliqLinkedAccounts.self, from: Data("{}".utf8))
        #expect(!v.enabled && v.links.isEmpty && v.history.isEmpty && v.note == nil)
    }

    @Test func readsTimesWithAndWithoutFractionalSeconds() {
        #expect(CliqLinkedAccounts.when("2026-12-08T10:00:00.000Z") != "2026-12-08T10:00:00.000Z")
        #expect(CliqLinkedAccounts.when("2026-12-08T10:00:00Z") != "2026-12-08T10:00:00Z")
        #expect(CliqLinkedAccounts.when("not a time") == "not a time")
    }

    @MainActor @Test func isShownOnlyWhenCliqIsTwoWayAndTheDaemonKnowsTheRoutes() async {
        let api = FakeLinksAPI()
        let m = CliqLinkedAccountsModel(api: api)
        #expect(!m.visible)
        await m.load()
        #expect(m.visible)
        api.view = CliqLinkedAccounts(enabled: false)
        await m.load()
        #expect(!m.visible)
        api.view = nil
        await m.load()
        #expect(!m.visible)
    }

    @MainActor @Test func unlinkAsksTheDaemonThenReloads() async {
        let api = FakeLinksAPI()
        api.view = try? JSONDecoder().decode(CliqLinkedAccounts.self, from: json)
        let m = CliqLinkedAccountsModel(api: api)
        await m.load()
        #expect(m.view?.links.count == 1)
        await m.unlink("L1")
        #expect(api.calls == ["view", "unlink L1", "view"])
        #expect(m.view?.links.isEmpty == true)
        #expect(m.working == nil && m.notice == nil)
    }

    @MainActor @Test func aRefusedUnlinkShowsTheDaemonsWords() async {
        let api = FakeLinksAPI()
        api.unlink = CliqMirrorOutcome(ok: false, reason: "Squeak's cloud could not unlink that just now.")
        let m = CliqLinkedAccountsModel(api: api)
        await m.unlink("L1")
        #expect(m.notice == "Squeak's cloud could not unlink that just now.")
    }

    @MainActor @Test func aDaemonThatIsAwayLeavesOneFixedSentence() async {
        let api = FakeLinksAPI()
        api.fail = true
        let m = CliqLinkedAccountsModel(api: api)
        await m.unlink("L1")
        #expect(m.notice == "Squeak couldn't be reached. Try again in a moment.")
        #expect(m.working == nil)
    }
}
