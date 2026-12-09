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

    @Test func anAbsentBlockOrUnknownValuesDecodeQuietly() throws {
        #expect(try decode("{}").hosted == nil)
        let h = try hosted(#""state":"future","legacy":"other""#)
        #expect(h?.phase == nil && h?.legacy == nil)
        #expect(h?.statusSentence() == nil)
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
