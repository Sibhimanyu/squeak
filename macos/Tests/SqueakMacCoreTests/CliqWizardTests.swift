import Foundation
import Testing
@testable import SqueakMacCore

private func fixtureData(_ name: String) throws -> Data {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "cliq-wizard"))
    return try Data(contentsOf: url)
}

private func fixture(_ name: String) throws -> CliqWizardView {
    try JSONDecoder().decode(CliqWizardView.self, from: fixtureData(name))
}

private final class WizardStub: HTTPTransport, @unchecked Sendable {
    var status: Int
    var body: Data
    private(set) var requests: [HTTPRequest] = []
    init(status: Int = 200, body: Data) { self.status = status; self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return HTTPResponse(status: status, body: body)
    }
}

private final class FakeWizardAPI: CliqWizardAPI, @unchecked Sendable {
    var view: CliqWizardView?
    var fail = false
    var calls: [String] = []
    init(_ view: CliqWizardView?) { self.view = view }
    private func answer(_ call: String) throws -> CliqWizardView? {
        calls.append(call)
        if fail { throw AdapterError.daemonDown }
        return view
    }
    func cliqWizard() async throws -> CliqWizardView? { try answer("view") }
    func cliqWizardHost(_ host: String) async throws -> CliqWizardView? { try answer("host \(host)") }
    func cliqWizardBot(uniqueName: String) async throws -> CliqWizardView? { try answer("bot \(uniqueName)") }
    func cliqWizardToken(_ token: String) async throws -> CliqWizardView? { try answer("token") }
    func cliqWizardOwner(confirm: Bool) async throws -> CliqWizardView? { try answer("owner \(confirm)") }
    func cliqWizardLink(pondId: String) async throws -> CliqWizardView? { try answer("link \(pondId)") }
    func cliqWizardUnlink(pondId: String) async throws -> CliqWizardView? { try answer("unlink \(pondId)") }
    func cliqWizardSkipPonds() async throws -> CliqWizardView? { try answer("skip") }
    func cliqWizardDisconnect() async throws -> CliqWizardView? { try answer("disconnect") }
    func cliqWizardCheck() async throws -> CliqWizardView? { try answer("check") }
}

@Suite("Cliq setup wizard")
struct CliqWizardTests {
    @Test func everyFixtureDecodesInTheFixedStepOrder() throws {
        let order = ["start", "bot", "key", "code", "hi", "ponds", "connected"]
        for name in ["start", "bot", "key", "code", "hi", "ponds", "connected", "error", "busy"] {
            let view = try fixture(name)
            #expect(view.steps.map(\.id) == order, "\(name)")
            #expect(view.cliqHosts.contains(view.cliqHost), "\(name)")
            #expect(view.pieces.map(\.id) == ["message", "participation", "incoming", "button", "reply"], "\(name)")
        }
    }

    @Test func theCurrentStepAndTicksAreTheDaemons() throws {
        let code = try fixture("code")
        #expect(code.step == "code")
        #expect(code.steps.filter(\.done).map(\.id) == ["start", "bot", "key"])
        #expect(code.steps.first { $0.id == "ponds" }?.optional == true)
        // Only the incoming handler has been heard; participation waits for a channel (step 6).
        #expect(code.pieces.map(\.heard) == [false, false, true, false, false])
        #expect(code.pieces[2].heardAt != nil && code.pieces[0].heardAt == nil)
        #expect(code.key.tokenSaved && code.key.connection.name == "squeakmirror" && code.key.connection.scopes.count == 6)
        // The daemon sends tokenUrl as words naming where in Cliq, not a link.
        #expect(CliqWizardPage.link(code.key.tokenUrl) == nil && !code.key.tokenUrl.isEmpty)
    }

    @Test func nextUnlocksOnlyWhenTheDaemonSaysTheStepIsDone() throws {
        let code = try fixture("code")
        #expect(!CliqWizardPage.canAdvance(from: "code", in: code))
        // The participation piece never gates the code step: three gating pieces are unheard.
        #expect(CliqWizardPage.nextLabel(for: "code", in: code) == "Next (3 to go)")
        #expect(!CliqWizardPage.gates(code.pieces[1]) && code.pieces.filter(CliqWizardPage.gates).count == 4)
        #expect(CliqWizardPage.canAdvance(from: "key", in: code))
        #expect(CliqWizardPage.next(after: "code", in: code) == "hi")
        #expect(CliqWizardPage.previous(before: "start", in: code) == nil)
        #expect(CliqWizardPage.next(after: "connected", in: code) == nil)
        // The Ponds step is optional, so it never blocks; its Next reads Done.
        #expect(CliqWizardPage.canAdvance(from: "ponds", in: code) && CliqWizardPage.nextLabel(for: "ponds", in: code) == "Done")
        let hi = try fixture("hi")
        #expect(CliqWizardPage.canAdvance(from: "code", in: hi) && CliqWizardPage.nextLabel(for: "code", in: hi) == "Next")
        #expect(!CliqWizardPage.canAdvance(from: "hi", in: hi))
    }

    @Test func sayHiCarriesTheHeardPersonAndPondsCarryTheirState() throws {
        let hi = try fixture("hi")
        #expect(hi.step == "hi" && hi.heardOwner != nil && hi.owner == nil)
        #expect(CliqWizardPage.initials("Ada L") == "AL" && CliqWizardPage.initials("") == "?")
        let ponds = try fixture("ponds")
        // After hi the step is ponds (until a Pond is linked or skipped), with the confirmed owner.
        #expect(ponds.step == "ponds" && ponds.owner?.email == "ada@example.com")
        #expect(ponds.ponds.allSatisfy { !$0.linked })
        let linked = try fixture("connected")
        // Order is the daemon's; the client does not re-sort.
        #expect(linked.ponds.map(\.pondName) == ["greenroom", "heresay", "rasanai"])
        #expect(CliqWizardPage.needsBot(linked.ponds[0]) && !CliqWizardPage.needsBot(linked.ponds[1]) && !CliqWizardPage.needsBot(linked.ponds[2]))
        #expect(linked.ponds[0].threadsOn == true && linked.ponds[1].threadsOn == nil && linked.ponds[1].channelName == nil)
    }

    @Test func connectedCarriesStatusWithFixSentences() throws {
        let c = try fixture("connected")
        #expect(c.step == "connected" && c.steps.allSatisfy(\.done))
        #expect(c.status.count == 4)
        let broken = try #require(c.status.first { !$0.ok })
        #expect(broken.fix?.isEmpty == false)
        #expect(c.status.filter(\.ok).allSatisfy { $0.fix == nil })
    }

    @Test func errorAndBusyArrivePlain() throws {
        #expect(try fixture("error").error == "That is not one of Cliq's data centres.")
        #expect(try fixture("busy").busy == "Restarting the Squeak service…")
        #expect(try fixture("start").error == nil && fixture("start").busy == nil)
    }


    @Test func aSparseOrOddAnswerDecodesToEmptyNotAnError() throws {
        let v = try JSONDecoder().decode(CliqWizardView.self, from: Data(#"{"steps":[{"id":"a","title":"A"},{"nope":1}],"pieces":"bad","ponds":[{"pondId":"p"}]}"#.utf8))
        #expect(v.step == "start" && v.pieces.isEmpty && v.cliqHosts.isEmpty && v.heardOwner == nil && v.owner == nil)
        #expect(v.steps.map(\.id) == ["a", ""])
        #expect(v.ponds.map(\.pondId) == ["p"] && !v.ponds[0].linked)
        _ = try JSONDecoder().decode(CliqWizardView.self, from: Data("{}".utf8))
    }

    @Test func aPieceNeverPrintsItsCode() throws {
        let piece = try fixture("code").pieces[0]
        #expect(!piece.code.isEmpty)
        #expect(!"\(piece)".contains(piece.code) && !String(reflecting: piece).contains(piece.code))
        #expect("\(piece)" == "Piece(message, heard: false)")
    }

    @Test func linksOpenOnlyForHttps() {
        #expect(CliqWizardPage.link("https://cliq.zoho.in/bots") != nil)
        #expect(CliqWizardPage.link("javascript:alert(1)") == nil && CliqWizardPage.link("file:///etc/hosts") == nil && CliqWizardPage.link("") == nil)
        #expect(CliqWizardPage.scopesText(["A.B", "C.D"]) == "A.B,C.D")
    }

    // MARK: The client: every contract route

    @Test func theClientCallsEveryContractRoute() async throws {
        let t = WizardStub(body: try fixtureData("start"))
        let c = DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: t, tokenProvider: { "tok" })
        _ = try await c.cliqWizard()
        _ = try await c.cliqWizardHost("cliq.zoho.com")
        _ = try await c.cliqWizardBot(uniqueName: "squeak")
        _ = try await c.cliqWizardToken("TOKEN-VALUE")
        _ = try await c.cliqWizardOwner(confirm: true)
        _ = try await c.cliqWizardLink(pondId: "p1")
        _ = try await c.cliqWizardUnlink(pondId: "p1")
        _ = try await c.cliqWizardCheck()
        _ = try await c.cliqWizardSkipPonds()
        _ = try await c.cliqWizardDisconnect()
        func body(_ i: Int) -> String { String(decoding: t.requests[i].body ?? Data(), as: UTF8.self) }
        let got = t.requests.map { "\($0.method) \($0.url.path)" }
        #expect(got == [
            "GET /control/cliq/wizard", "POST /control/cliq/wizard/host", "POST /control/cliq/wizard/bot",
            "POST /control/cliq/wizard/token", "POST /control/cliq/wizard/owner", "POST /control/cliq/wizard/pond/link",
            "POST /control/cliq/wizard/pond/unlink", "POST /control/cliq/wizard/check", "POST /control/cliq/wizard/ponds/skip",
            "POST /control/cliq/wizard/disconnect",
        ])
        #expect(t.requests.allSatisfy { $0.headers["x-squeak-token"] == "tok" })
        #expect(body(1) == #"{"cliqHost":"cliq.zoho.com"}"#)
        #expect(body(2) == #"{"uniqueName":"squeak"}"#)
        #expect(body(3) == #"{"token":"TOKEN-VALUE"}"#)
        #expect(body(4) == #"{"confirm":true}"#)
        #expect(body(5) == #"{"pondId":"p1"}"#)
    }

    @Test func anOlderDaemonAnswersNilNotAnError() async throws {
        for status in [404, 503] {
            let c = DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: WizardStub(status: status, body: Data("{}".utf8)), tokenProvider: { "tok" })
            #expect(try await c.cliqWizard() == nil)
            #expect(try await c.cliqWizardCheck() == nil)
        }
    }

    // MARK: The model

    @MainActor @Test func theModelFollowsTheDaemonsStepUntilThePersonClicksAnother() async throws {
        let api = FakeWizardAPI(try fixture("code"))
        let m = CliqWizardModel(api: api)
        #expect(m.current == "start" && m.view == nil)
        await m.load()
        #expect(m.current == "code")
        m.show("bot")
        #expect(m.current == "bot")
        await m.load()
        #expect(m.current == "bot", "a poll with the same daemon step keeps the person's page")
        api.view = try fixture("hi")
        await m.load()
        #expect(m.current == "hi", "the daemon moved on, so the page follows")
    }

    @MainActor @Test func actionsPostAndAdoptTheReturnedView() async throws {
        let api = FakeWizardAPI(try fixture("key"))
        let m = CliqWizardModel(api: api)
        await m.setHost("cliq.zoho.com")
        await m.makeBot(uniqueName: "squeak")
        await m.saveToken("T")
        await m.confirmOwner(false)
        await m.link("p1")
        await m.unlink("p1")
        await m.skipPonds()
        await m.check()
        #expect(api.calls == ["host cliq.zoho.com", "bot squeak", "token", "owner false", "link p1", "unlink p1", "skip", "check"])
        #expect(m.view?.step == "key" && !m.working && m.notice == nil)
    }

    @MainActor @Test func disconnectReturnsToTheDaemonsStep() async throws {
        let api = FakeWizardAPI(try fixture("connected"))
        let m = CliqWizardModel(api: api)
        await m.load()
        m.show("start")
        api.view = try fixture("start")
        await m.disconnect()
        #expect(api.calls.last == "disconnect" && m.current == "start" && m.view?.step == "start")
    }

    @MainActor @Test func anUnreachableDaemonShowsASentenceAndKeepsTheLastView() async throws {
        let api = FakeWizardAPI(try fixture("code"))
        let m = CliqWizardModel(api: api)
        await m.load()
        api.fail = true
        await m.load()
        #expect(m.notice == nil && m.view?.step == "code", "a failed poll is silent")
        await m.check()
        #expect(m.notice == "Squeak couldn't be reached. Try again in a moment." && m.view?.step == "code")
    }

    @MainActor @Test func anOlderDaemonMarksItOutdated() async throws {
        let m = CliqWizardModel(api: FakeWizardAPI(nil))
        await m.load()
        #expect(m.outdated && m.view == nil)
    }
}
