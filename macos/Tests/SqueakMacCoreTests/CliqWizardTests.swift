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

private let allFixtures = [
    "welcome", "cliq", "bot", "bot-settings", "token", "connection", "connection-verified", "code", "you", "done", "error", "busy",
]
private let stepOrder = ["welcome", "cliq", "bot", "botSettings", "token", "connection", "code", "you", "done"]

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
    func cliqWizardStart() async throws -> CliqWizardView? { try answer("start") }
    func cliqWizardHost(_ host: String) async throws -> CliqWizardView? { try answer("host \(host)") }
    func cliqWizardBot(uniqueName: String) async throws -> CliqWizardView? { try answer("bot \(uniqueName)") }
    func cliqWizardBotSettings(done: Bool) async throws -> CliqWizardView? { try answer("bot-settings \(done)") }
    func cliqWizardToken(_ token: String) async throws -> CliqWizardView? { try answer("token") }
    func cliqWizardConnectionLater() async throws -> CliqWizardView? { try answer("connection later") }
    func cliqWizardOwner(confirm: Bool) async throws -> CliqWizardView? { try answer("owner \(confirm)") }
    func cliqWizardDisconnect() async throws -> CliqWizardView? { try answer("disconnect") }
    func cliqWizardCheck() async throws -> CliqWizardView? { try answer("check") }
}

@Suite("Cliq setup wizard")
struct CliqWizardTests {
    @Test func everyFixtureDecodesInTheFixedStepOrder() throws {
        for name in allFixtures {
            let view = try fixture(name)
            #expect(view.steps.map(\.id) == stepOrder, "\(name)")
            #expect(view.cliqHosts.contains(view.cliqHost), "\(name)")
            #expect(view.pieces.map(\.id) == ["message", "incoming", "participation", "button", "reply"], "\(name)")
            #expect(view.pieces.map(\.optional) == [false, false, true, false, false], "\(name)")
        }
    }

    @Test func eachFixtureOpensOnTheScreenTheDaemonNames() throws {
        let expected = [
            "welcome": "welcome", "cliq": "cliq", "bot": "bot", "bot-settings": "botSettings", "token": "token",
            "connection": "connection", "connection-verified": "code", "code": "code", "you": "you", "done": "done",
        ]
        for (name, step) in expected {
            let view = try fixture(name)
            let position = CliqWizardPage.start(view)
            #expect(view.step == step && position.step == step, "\(name)")
            // The step is the first one not done, and every step before it is done.
            let firstUndone = view.steps.first { !$0.done }?.id ?? "done"
            #expect(view.step == firstUndone, "\(name)")
        }
    }

    @Test func theDaemonCountsTheTicksAndThePieceToDo() throws {
        let code = try fixture("code")
        #expect(code.steps.filter(\.done).map(\.id) == ["welcome", "cliq", "bot", "botSettings", "token", "connection"])
        // The message and incoming handlers are heard; the Participation handler never gates, so the next piece is the button.
        #expect(code.pieces.map(\.heard) == [true, true, false, false, false])
        #expect(code.piece == 3 && CliqWizardPage.start(code) == CliqWizardPosition(step: "code", piece: 3))
        #expect(code.pieces[0].heardAt != nil && code.pieces[2].heardAt == nil)
        #expect(code.key.tokenSaved && code.key.connection.name == "squeakmirror" && code.key.connection.scopes.count == 6)
        // The daemon sends tokenUrl as words naming where in Cliq, not a link.
        #expect(CliqWizardPage.link(code.key.tokenUrl) == nil && !code.key.tokenUrl.isEmpty)
        let welcome = try fixture("welcome")
        #expect(welcome.steps.allSatisfy { !$0.done } && welcome.piece == 0 && !welcome.key.tokenSaved)
    }

    @Test func pieceCopyAndTheRealLineCountComeFromTheDaemon() throws {
        let code = try fixture("code")
        for piece in code.pieces {
            #expect(piece.lines == piece.code.split(separator: "\n", omittingEmptySubsequences: false).count, "\(piece.id)")
            #expect(piece.crumbs.count >= 3 && !piece.lede.isEmpty && !piece.caption.isEmpty && !piece.tick.isEmpty && !piece.heardText.isEmpty)
        }
        let button = code.pieces[3]
        #expect(button.fields.map(\.value) == ["squeakbutton", "Button"])
        #expect(code.pieces[4].fields.map(\.value) == ["squeakreply", "Form"])
        #expect(code.pieces[0].fields.isEmpty)
        #expect(CliqWizardPage.linesText(1) == "1 line" && CliqWizardPage.linesText(84) == "84 lines")
        #expect(code.bot.settings.count == 2)
    }

    @Test func theConnectionStepSaysVerifiedOrWaitingForTheCode() throws {
        let waiting = try fixture("connection")
        #expect(waiting.step == "connection" && !waiting.connection.verified && waiting.connection.waitingForCode)
        #expect(waiting.connection.checkedAt == nil && waiting.connection.error == nil)
        // Continue is on even so: "we'll check this after the code is pasted".
        #expect(CliqWizardPage.canContinue(CliqWizardPosition(step: "connection"), in: waiting))
        let verified = try fixture("connection-verified")
        #expect(verified.connection.verified && !verified.connection.waitingForCode && verified.connection.checkedAt != nil)
        #expect(verified.steps.first { $0.id == "connection" }?.done == true)
    }

    // MARK: One task per screen

    @Test func positionsStepThroughNineStepsAndFivePieces() throws {
        let v = try fixture("done")
        #expect(CliqWizardPage.stepLabel(CliqWizardPosition(step: "welcome"), in: v) == "Step 1 of 9")
        #expect(CliqWizardPage.stepLabel(CliqWizardPosition(step: "code", piece: 3), in: v) == "Step 7 of 9")
        #expect(CliqWizardPage.stepLabel(CliqWizardPosition(step: "done"), in: v) == "Step 9 of 9")
        #expect(CliqWizardPage.next(CliqWizardPosition(step: "welcome"), in: v) == CliqWizardPosition(step: "cliq"))
        #expect(CliqWizardPage.next(CliqWizardPosition(step: "connection"), in: v) == CliqWizardPosition(step: "code", piece: 0))
        // Inside the handlers Continue and Back move one piece, then leave the step.
        #expect(CliqWizardPage.next(CliqWizardPosition(step: "code", piece: 0), in: v) == CliqWizardPosition(step: "code", piece: 1))
        #expect(CliqWizardPage.next(CliqWizardPosition(step: "code", piece: 4), in: v) == CliqWizardPosition(step: "you"))
        #expect(CliqWizardPage.previous(CliqWizardPosition(step: "code", piece: 1), in: v) == CliqWizardPosition(step: "code", piece: 0))
        #expect(CliqWizardPage.previous(CliqWizardPosition(step: "code", piece: 0), in: v) == CliqWizardPosition(step: "connection"))
        #expect(CliqWizardPage.previous(CliqWizardPosition(step: "you"), in: v) == CliqWizardPosition(step: "code", piece: 4))
        #expect(CliqWizardPage.previous(CliqWizardPosition(step: "welcome"), in: v) == nil)
        #expect(CliqWizardPage.next(CliqWizardPosition(step: "done"), in: v) == nil)
    }

    @Test func theProgressBarFillsWithTheStepAndTheHandlersCountByPiece() throws {
        let v = try fixture("done")
        let first = CliqWizardPage.progress(CliqWizardPosition(step: "welcome"), in: v)
        let token = CliqWizardPage.progress(CliqWizardPosition(step: "token"), in: v)
        let piece0 = CliqWizardPage.progress(CliqWizardPosition(step: "code", piece: 0), in: v)
        let piece4 = CliqWizardPage.progress(CliqWizardPosition(step: "code", piece: 4), in: v)
        let you = CliqWizardPage.progress(CliqWizardPosition(step: "you"), in: v)
        #expect(first == 0.06 && first < token && token < piece0 && piece0 < piece4 && piece4 < you)
        #expect(abs(piece0 - 6.0 / 9) < 0.0001)
        #expect(CliqWizardPage.progress(CliqWizardPosition(step: "done"), in: v) == 1)
    }

    @Test func continueIsOnWhenThePieceIsHeardOrMayBeSkippedAndTheDaemonSaysTheStepIsDone() throws {
        let code = try fixture("code")
        func on(_ piece: Int) -> Bool { CliqWizardPage.canContinue(CliqWizardPosition(step: "code", piece: piece), in: code) }
        // Heard: message, incoming. Participation may be skipped forward. Button and reply are not heard.
        #expect(on(0) && on(1) && on(2) && !on(3) && !on(4))
        #expect(CliqWizardPage.gates(code.pieces[0]) && !CliqWizardPage.gates(code.pieces[2]))
        let token = try fixture("token")
        #expect(!CliqWizardPage.canContinue(CliqWizardPosition(step: "token"), in: token), "the token is not saved yet")
        let connection = try fixture("connection")
        #expect(CliqWizardPage.canContinue(CliqWizardPosition(step: "token"), in: connection), "the daemon says the token is saved")
        let you = try fixture("you")
        #expect(CliqWizardPage.canContinue(CliqWizardPosition(step: "bot"), in: try fixture("welcome")))
        #expect(!CliqWizardPage.canContinue(CliqWizardPosition(step: "you"), in: you))
    }

    @Test func thePersonNeverGoesPastTheDaemonsStep() throws {
        let token = try fixture("token")
        #expect(CliqWizardPage.clamped(CliqWizardPosition(step: "done"), in: token) == CliqWizardPosition(step: "token"))
        #expect(CliqWizardPage.clamped(CliqWizardPosition(step: "bot"), in: token) == CliqWizardPosition(step: "bot"))
        let code = try fixture("code")
        #expect(CliqWizardPage.clamped(CliqWizardPosition(step: "code", piece: 4), in: code) == CliqWizardPosition(step: "code", piece: 3))
        #expect(CliqWizardPage.clamped(CliqWizardPosition(step: "code", piece: 1), in: code) == CliqWizardPosition(step: "code", piece: 1))
        #expect(CliqWizardPage.clamped(CliqWizardPosition(step: "connection"), in: code) == CliqWizardPosition(step: "connection"))
    }

    @Test func uniqueNamesAreLowercaseLettersAndDigits() {
        #expect(CliqWizardPage.validUniqueName("squeak") && CliqWizardPage.validUniqueName("squeak2"))
        #expect(!CliqWizardPage.validUniqueName("") && !CliqWizardPage.validUniqueName("Squeak") && !CliqWizardPage.validUniqueName("my bot"))
        #expect(!CliqWizardPage.validUniqueName(String(repeating: "a", count: 51)) && CliqWizardPage.validUniqueName(String(repeating: "a", count: 50)))
        #expect(CliqWizardPage.region("cliq.zoho.in") == "India" && CliqWizardPage.region("cliq.zoho.sa") == "Saudi Arabia")
    }

    @Test func youCarriesTheHeardPersonAndDoneCarriesFourRowsWithFixSentences() throws {
        let you = try fixture("you")
        #expect(you.step == "you" && you.heardOwner != nil && you.owner == nil)
        #expect(CliqWizardPage.initials("Ada L") == "AL" && CliqWizardPage.initials("") == "?")
        let done = try fixture("done")
        #expect(done.step == "done" && done.steps.allSatisfy(\.done) && done.owner?.email == "owner@example.com")
        #expect(done.status.map(\.id) == ["bot", "you", "handlers", "connection"])
        #expect(done.status.map(\.label) == ["Bot", "You", "Handlers", "Connection"])
        #expect(done.status.allSatisfy { !$0.detail.isEmpty })
        let broken = try #require(done.status.first { !$0.ok })
        #expect(broken.fix?.isEmpty == false)
        #expect(done.status.filter(\.ok).allSatisfy { $0.fix == nil })
    }

    @Test func errorAndBusyArrivePlain() throws {
        #expect(try fixture("error").error == "That is not one of Cliq's data centres.")
        #expect(try fixture("busy").busy == "Restarting the Squeak service…")
        #expect(try fixture("welcome").error == nil && fixture("welcome").busy == nil)
    }

    @Test func aSparseOrOddAnswerDecodesToEmptyNotAnError() throws {
        let v = try JSONDecoder().decode(CliqWizardView.self, from: Data(#"{"steps":[{"id":"a","title":"A"},{"nope":1}],"pieces":"bad","ponds":[{"pondId":"p"}]}"#.utf8))
        #expect(v.step == "welcome" && v.piece == 0 && v.pieces.isEmpty && v.cliqHosts.isEmpty && v.heardOwner == nil && v.owner == nil)
        #expect(!v.connection.verified && v.connection.error == nil)
        #expect(v.steps.map(\.id) == ["a", ""])
        #expect(v.ponds.map(\.pondId) == ["p"] && !v.ponds[0].linked)
        _ = try JSONDecoder().decode(CliqWizardView.self, from: Data("{}".utf8))
        // With no pieces and no steps the page still has a place to stand.
        let empty = CliqWizardView()
        #expect(CliqWizardPage.start(empty) == CliqWizardPosition(step: "welcome"))
        #expect(CliqWizardPage.next(CliqWizardPosition(step: "welcome"), in: empty) == nil)
    }

    @Test func aPieceNeverPrintsItsCode() throws {
        let piece = try fixture("code").pieces[0]
        #expect(!piece.code.isEmpty)
        #expect(!"\(piece)".contains(piece.code) && !String(reflecting: piece).contains(piece.code))
        #expect("\(piece)" == "Piece(message, heard: true)")
    }

    @Test func linksOpenOnlyForHttps() {
        #expect(CliqWizardPage.link("https://cliq.zoho.in/bots") != nil)
        #expect(CliqWizardPage.link("javascript:alert(1)") == nil && CliqWizardPage.link("file:///etc/hosts") == nil && CliqWizardPage.link("") == nil)
        #expect(CliqWizardPage.scopesText(["A.B", "C.D"]) == "A.B,C.D")
    }

    @Test func theRemoveDialogTellsWhatStaysAndWhatToRedo() {
        #expect(CliqWizardPage.removeMessage == "Squeak stops posting to Cliq. Your Cliq channels stay. You'll need to set it up again.")
    }

    // MARK: The client: every contract route

    @Test func theClientCallsEveryContractRoute() async throws {
        let t = WizardStub(body: try fixtureData("welcome"))
        let c = DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: t, tokenProvider: { "tok" })
        _ = try await c.cliqWizard()
        _ = try await c.cliqWizardStart()
        _ = try await c.cliqWizardHost("cliq.zoho.com")
        _ = try await c.cliqWizardBot(uniqueName: "squeak")
        _ = try await c.cliqWizardBotSettings(done: true)
        _ = try await c.cliqWizardToken("TOKEN-VALUE")
        _ = try await c.cliqWizardConnectionLater()
        _ = try await c.cliqWizardOwner(confirm: true)
        _ = try await c.cliqWizardCheck()
        _ = try await c.cliqWizardDisconnect()
        func body(_ i: Int) -> String { String(decoding: t.requests[i].body ?? Data(), as: UTF8.self) }
        let got = t.requests.map { "\($0.method) \($0.url.path)" }
        #expect(got == [
            "GET /control/cliq/wizard", "POST /control/cliq/wizard/start", "POST /control/cliq/wizard/host",
            "POST /control/cliq/wizard/bot", "POST /control/cliq/wizard/bot-settings", "POST /control/cliq/wizard/token",
            "POST /control/cliq/wizard/connection", "POST /control/cliq/wizard/owner", "POST /control/cliq/wizard/check",
            "POST /control/cliq/wizard/disconnect",
        ])
        #expect(t.requests.allSatisfy { $0.headers["x-squeak-token"] == "tok" })
        #expect(body(2) == #"{"cliqHost":"cliq.zoho.com"}"#)
        #expect(body(3) == #"{"uniqueName":"squeak"}"#)
        #expect(body(4) == #"{"done":true}"#)
        #expect(body(5) == #"{"token":"TOKEN-VALUE"}"#)
        #expect(body(6) == #"{"later":true}"#)
        #expect(body(7) == #"{"confirm":true}"#)
    }

    @Test func anOlderDaemonAnswersNilNotAnError() async throws {
        for status in [404, 503] {
            let c = DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: WizardStub(status: status, body: Data("{}".utf8)), tokenProvider: { "tok" })
            #expect(try await c.cliqWizard() == nil)
            #expect(try await c.cliqWizardCheck() == nil)
        }
    }

    // MARK: The model

    @MainActor @Test func theModelOpensWhereTheDaemonSaysThenHoldsThePersonsPlace() async throws {
        let api = FakeWizardAPI(try fixture("code"))
        let m = CliqWizardModel(api: api)
        #expect(m.position.step == "welcome" && m.view == nil)
        await m.load()
        #expect(m.position == CliqWizardPosition(step: "code", piece: 3))
        m.back()
        #expect(m.position == CliqWizardPosition(step: "code", piece: 2))
        // The daemon moves on (the button is heard): the person's place holds until they press Continue.
        api.view = try fixture("you")
        await m.load()
        #expect(m.position == CliqWizardPosition(step: "code", piece: 2))
        m.advance()
        m.advance()
        #expect(m.position == CliqWizardPosition(step: "code", piece: 4))
        m.advance()
        #expect(m.position.step == "you")
        m.back()
        #expect(m.position == CliqWizardPosition(step: "code", piece: 4))
    }

    @MainActor @Test func continueNeverRunsAheadOfTheDaemon() async throws {
        let api = FakeWizardAPI(try fixture("token"))
        let m = CliqWizardModel(api: api)
        await m.load()
        #expect(m.position.step == "token")
        m.advance()
        // The daemon still says token is not done: the page stays on the furthest allowed step.
        #expect(m.position.step == "token")
        api.view = try fixture("welcome")
        await m.load()
        #expect(m.position.step == "welcome", "a daemon that went back (disconnect elsewhere) pulls the page back")
    }

    @MainActor @Test func actionsPostAdoptTheViewAndOnlyThenMoveOn() async throws {
        let api = FakeWizardAPI(try fixture("welcome"))
        let m = CliqWizardModel(api: api)
        await m.load()
        api.view = try fixture("cliq")
        await m.proceed { await m.start() }
        #expect(m.position.step == "cliq")
        api.view = try fixture("bot")
        await m.proceed { await m.setHost("cliq.zoho.in") }
        #expect(m.position.step == "bot")
        var refused = try fixture("bot")
        refused.error = "A bot's unique name is lowercase letters and digits only."
        api.view = refused
        let before = m.position
        await m.proceed { await m.makeBot(uniqueName: "squeak") }
        #expect(m.position == before, "a daemon error holds the page")
        #expect(m.view?.error != nil)
        #expect(api.calls == ["view", "start", "host cliq.zoho.in", "bot squeak"])
    }

    @MainActor @Test func everyActionIsOneCall() async throws {
        let api = FakeWizardAPI(try fixture("code"))
        let m = CliqWizardModel(api: api)
        _ = await m.start()
        _ = await m.setHost("cliq.zoho.com")
        _ = await m.makeBot(uniqueName: "squeak")
        _ = await m.botSettingsDone()
        _ = await m.saveToken("T")
        _ = await m.connectionLater()
        _ = await m.confirmOwner(false)
        await m.check()
        #expect(api.calls == ["start", "host cliq.zoho.com", "bot squeak", "bot-settings true", "token", "connection later", "owner false", "check"])
        #expect(m.view?.step == "code" && !m.working && m.notice == nil)
    }

    @MainActor @Test func disconnectReturnsToTheDaemonsStep() async throws {
        let api = FakeWizardAPI(try fixture("done"))
        let m = CliqWizardModel(api: api)
        await m.load()
        #expect(m.position.step == "done")
        api.view = try fixture("welcome")
        await m.disconnect()
        #expect(api.calls.last == "disconnect" && m.position.step == "welcome" && m.view?.step == "welcome")
    }

    @MainActor @Test func runningTheSetupAgainStartsAtWelcome() async throws {
        let m = CliqWizardModel(api: FakeWizardAPI(try fixture("done")))
        await m.load()
        m.restart()
        #expect(m.position.step == "welcome")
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
        var moved = false
        await m.proceed { let ok = await m.start(); moved = ok; return ok }
        #expect(!moved)
    }

    @MainActor @Test func anOlderDaemonMarksItOutdated() async throws {
        let m = CliqWizardModel(api: FakeWizardAPI(nil))
        await m.load()
        #expect(m.outdated && m.view == nil)
    }
}
