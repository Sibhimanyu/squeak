import Foundation
import Testing
@testable import SqueakMacCore

private func voice(_ json: String) -> VoiceSettings {
    try! JSONDecoder().decode(VoiceSettings.self, from: try VoiceJSON.data(json))
}

private func gateway(_ state: GatewayStatusState = .ok, version: String? = "0.11.0", latest: String? = "0.11.0", update: Bool = false) -> GatewayView {
    GatewayView(status: GatewayStatus(state: state, version: version), latestVersion: latest, updateAvailable: update)
}

/// Everything done: gateway ok and current, extension, PIN, realistic voice, an answered test.
private let readyVoice = #"""
{"mode":"gateway","callee":"101","pin":"set","policy":{"outgoing":"always","incoming":"always"},
 "natural":{"installed":true,"enabled":true,"voice":"af_heart"},
 "lastTest":{"at":1,"status":"answered","letter":"A"}}
"""#

private func facts(_ v: VoiceSettings?, gateway g: GatewayView? = gateway(), setup: NaturalSetupStatus? = nil,
                   reachable: Bool = true, outdated: Bool = false, placing: Bool = false,
                   update: GatewayUpdateWatch.Phase? = nil) -> PhoneCallsFacts {
    PhoneCallsFacts(daemonReachable: reachable, voice: v, voiceOutdated: outdated, gateway: g, naturalSetup: setup, testPlacing: placing, addonUpdate: update)
}

@Suite("Phone calls checklist") struct PhoneCallsChecklistTests {

    @Test func everythingDoneIsReady() {
        let c = PhoneCallsChecklist(facts(voice(readyVoice)))
        #expect(c.steps.map(\.id) == [.gateway, .addonUpdate, .extensionToRing, .pin, .realisticVoice, .testCall])
        #expect(c.steps.allSatisfy { $0.isDone })
        #expect(c.summary == .ready && c.summaryLine == "Phone calls are ready" && c.isReady)
    }

    @Test func noGatewayPairedBlocksTheRestAndCountsSteps() {
        let c = PhoneCallsChecklist(facts(voice(#"{"mode":"off","pin":"none","natural":{"installed":false,"enabled":true,"voice":"af_heart"}}"#), gateway: gateway(.none, version: nil, latest: nil)))
        #expect(c.step(.gateway)?.state == .todo && c.step(.gateway)?.action == .pairGateway)
        #expect(c.step(.addonUpdate)?.state == .blocked)
        #expect(c.step(.extensionToRing)?.state == .blocked)
        #expect(c.step(.pin)?.state == .blocked)
        #expect(c.step(.testCall)?.state == .blocked)
        // The optional realistic voice never counts: gateway, add-on, extension, PIN, test = 5.
        #expect(c.summary == .left(5) && c.summaryLine == "5 steps left")
    }

    @Test func daemonDownClaimsNothing() {
        let c = PhoneCallsChecklist(facts(voice(readyVoice), reachable: false))
        #expect(c.summary == .unavailable && c.steps.count == 6)
        #expect(c.steps.allSatisfy { $0.state == .unknown && $0.action == nil })
        #expect(!c.isReady)
        let never = PhoneCallsChecklist(facts(nil))
        #expect(never.summary == .unavailable)
    }

}

@Suite("Realistic voice install client") struct NaturalSetupTests {

    private actor Canned: HTTPTransport {
        var seen: [HTTPRequest] = []
        let status: Int, body: String
        init(_ status: Int, _ body: String) { self.status = status; self.body = body }
        func send(_ request: HTTPRequest) async throws -> HTTPResponse {
            seen.append(request)
            return HTTPResponse(status: status, body: Data(body.utf8))
        }
        func requests() -> [HTTPRequest] { seen }
    }

    private func client(_ t: Canned) -> DaemonClient {
        DaemonClient(baseURL: URL(string: "http://127.0.0.1:8477")!, transport: t, tokenProvider: { "tok" })
    }

    @Test func startPostsToTheDaemonWithTheTokenAndNothingElse() async throws {
        let t = Canned(200, #"{"state":"running","text":"Starting…","percent":0}"#)
        let outcome = try await client(t).startNaturalSetup()
        guard case let .started(s) = outcome else { Issue.record("not started"); return }
        #expect(s.isRunning)
        let req = await t.requests().first
        #expect(req?.method == "POST" && req?.url.path == "/control/voice/natural/setup")
        #expect(req?.headers["x-squeak-token"] == "tok" && req?.body == Data("{}".utf8))
    }

}
