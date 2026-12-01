import Foundation
import Testing
@testable import SqueakMacCore

private final class CloudStub: HTTPTransport, @unchecked Sendable {
    let status: Int, body: String
    private(set) var requests: [HTTPRequest] = []
    init(status: Int, body: String) { self.status = status; self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return HTTPResponse(status: status, body: Data(body.utf8))
    }
}

@Suite("Squeak cloud (hosted)")
struct CloudLayerTests {
    private func client(_ t: CloudStub) -> DaemonClient {
        DaemonClient(baseURL: URL(string: "http://127.0.0.1:1")!, transport: t, tokenProvider: { "tok" })
    }
    private func decode(_ json: String) throws -> CloudState { try JSONDecoder().decode(CloudState.self, from: Data(json.utf8)) }
    /// A hosted block as `HostedCloud.view` builds it: `state`, `signInUrl` and `webUrl` are always there.
    private func hosted(_ fields: String) throws -> HostedCloud? {
        try decode(#"{"hosted":{\#(fields),"signInUrl":"https://x.test/app/index.html","webUrl":"https://x.test/web"}}"#).hosted
    }

    @Test func decodesTheFullBlock() throws {
        let s = try hosted(#""state":"error","email":"a@b.c","error":"Relay unreachable.","legacy":"firebase","moving":false"#)
        #expect(s == HostedCloud(phase: .error, email: "a@b.c", error: "Relay unreachable.", legacy: .firebase, moving: false,
                                 signInUrl: "https://x.test/app/index.html", webUrl: "https://x.test/web"))
    }

    @Test func decodesAPartialBlock() throws {
        let s = try hosted(#""state":"ready","legacy":null"#)
        #expect(s?.phase == .ready)
        #expect(s?.email == nil)
        #expect(s?.legacy == nil)
    }

    @Test func aBlockWithoutAnAlwaysSentFieldIsNotRead() throws {
        // `state`, `signInUrl` and `webUrl` are in every view the daemon builds; a block missing one is dropped.
        #expect(try decode(#"{"hosted":{"signInUrl":"https://x.test/a","webUrl":"https://x.test/w"}}"#).hosted == nil)
        #expect(try decode(#"{"hosted":{"state":"ready","webUrl":"https://x.test/w"}}"#).hosted == nil)
        #expect(try decode(#"{"hosted":{"state":"ready","signInUrl":"https://x.test/a"}}"#).hosted == nil)
    }

    @Test func anAbsentBlockOrUnknownValuesDecodeQuietly() throws {
        #expect(try decode("{}").hosted == nil)
        let h = try hosted(#""state":"future","legacy":"other""#)
        #expect(h?.phase == nil && h?.legacy == nil)
        #expect(h?.statusSentence() == nil)
    }

    @Test func statusSentencePerState() {
        #expect(HostedCloud(phase: .needsSignIn).statusSentence() == "Sign in to connect")
        #expect(HostedCloud(phase: .connecting).statusSentence() == "Connecting…")
        #expect(HostedCloud(phase: .ready).statusSentence() == "Connected: your iPhone can reach this Mac")
        #expect(HostedCloud(phase: .error, error: "Nope.").statusSentence() == "Nope.")
        #expect(HostedCloud(phase: .error).statusSentence() == "Couldn't connect.")
    }

    @Test func knownAccountNeverSaysSignInToConnect() {
        let h = HostedCloud(phase: .needsSignIn, email: "a@b.co", legacy: .catalystOwn, signInUrl: "https://x.test/app/index.html")
        #expect(h.statusSentence(accountKnown: true) == "This Mac isn't connected yet")
        #expect(h.statusSentence(accountKnown: false) == "Sign in to connect")
        #expect(h.actionTitle(accountKnown: true) == "Connect…")
        #expect(h.actionTitle(accountKnown: false) == "Sign in…")
        #expect(h.legacySentence(accountKnown: true) == "This Mac still uses your own Catalyst setup. Connect to move it; your devices follow.")
        #expect(h.signInUrl == "https://x.test/app/index.html")
    }

    @Test func actionAndStatusByState() {
        #expect(HostedCloud(phase: .connecting).actionTitle(accountKnown: true) == nil)
        #expect(HostedCloud(phase: .connecting).statusSentence(accountKnown: true) == "Connecting…")
        #expect(HostedCloud(phase: .ready).actionTitle(accountKnown: true) == nil)
        #expect(HostedCloud(phase: .ready).statusSentence(accountKnown: true) == "Connected: your iPhone can reach this Mac")
        #expect(HostedCloud(phase: .error, error: "Nope.").actionTitle(accountKnown: true) == "Reconnect")
    }

    @Test func accountCardConnectionLine() throws {
        #expect(HostedCloud(phase: .ready).connectionLine(accountKnown: true) == AccountConnection(text: "Connected: your iPhone can reach this Mac", tone: .ok, retry: false))
        #expect(HostedCloud(phase: .connecting).connectionLine(accountKnown: true)?.text == "Connecting…")
        #expect(HostedCloud(phase: .connecting, moving: true).connectionLine(accountKnown: true)?.text == "Moving this Mac to your account…")
        #expect(HostedCloud(phase: .connecting, moveDeferred: true).connectionLine(accountKnown: true)?.retry == false)
        let err = HostedCloud(phase: .error, error: "Nope.").connectionLine(accountKnown: true)
        #expect(err == AccountConnection(text: "Nope.", tone: .error, retry: true))
        #expect(HostedCloud(phase: .needsSignIn).connectionLine(accountKnown: false) == nil)
        #expect(HostedCloud(phase: .needsSignIn).connectionLine(accountKnown: true)?.retry == true)
        #expect(HostedCloud(phase: nil).connectionLine(accountKnown: true) == nil)
        #expect(try hosted(#""state":"connecting","moveDeferred":true"#)?.moveDeferred == true)
    }

    @Test func legacySentencePerKindAndMoving() {
        #expect(HostedCloud(legacy: .firebase).legacySentence() == "This Mac still uses your own Firebase setup. Sign in to move it; your devices follow.")
        #expect(HostedCloud(legacy: .shared).legacySentence() == "This Mac still uses Squeak's old shared setup. Sign in to move it; your devices follow.")
        #expect(HostedCloud(legacy: .catalystOwn).legacySentence() == "This Mac still uses your own Catalyst setup. Sign in to move it; your devices follow.")
        #expect(HostedCloud(legacy: .firebase, moving: true).legacySentence() == nil)
        #expect(HostedCloud(phase: .ready).legacySentence() == nil)
    }

    @Test func cloudStateIsNilOn404() async throws {
        #expect(try await client(CloudStub(status: 404, body: "")).cloudState() == nil)
    }

    @Test func connectPostsAndMapsAnswers() async {
        let ok = CloudStub(status: 202, body: "{}")
        #expect(await client(ok).connectHosted().ok)
        #expect(ok.requests.first?.url.path == "/control/cloud/hosted/connect")
        #expect(ok.requests.first?.method == "POST")
        #expect(await client(CloudStub(status: 409, body: #"{"error":"not-signed-in"}"#)).connectHosted().error == "Sign in to Squeak first.")
        #expect(await client(CloudStub(status: 410, body: "")).connectHosted() == .routeMissing)
    }
}
