import Foundation
import Testing
@testable import SqueakMacCore

private final class PondStub: HTTPTransport, @unchecked Sendable {
    var status: Int, body: String
    private(set) var requests: [HTTPRequest] = []
    init(status: Int = 200, body: String = "{}") { self.status = status; self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return HTTPResponse(status: status, body: Data(body.utf8))
    }
}

private func client(_ t: PondStub, lines: @escaping @Sendable (HTTPRequest) -> AsyncThrowingStream<String, Error> = { _ in AsyncThrowingStream { $0.finish() } }) -> PondsClient {
    PondsClient(host: NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, lineSource: lines))
}

@Suite("Ponds client")
struct PondsClientTests {
    @Test func aHostWithoutTheRoutesAnswersNilAndNothingElse() async throws {
        let t = PondStub(status: 404, body: #"{"error":"not found"}"#)
        #expect(try await client(t).ponds() == nil)
        #expect(try await client(t).detail(id: "p1") == nil)
    }

    @Test func listDecodesTolerantlyAndSendsTheToken() async throws {
        let t = PondStub(body: #"{"ponds":[{"id":"p1","name":"Orchard","role":"owner","memberCount":3,"threadCount":4,"needsYou":1,"status":"active","statusLine":"s","endOffer":{"primary":"leave","words":{"menu":"m","title":"t","message":"m","button":"b"}},"gitRemote":"git@x:o.git","tint":210},{"name":"no id"},{"id":"p2"}]}"#)
        let list = try #require(try await client(t).ponds())
        // A row missing what the daemon always sends is dropped; it never fails the list.
        #expect(list.map(\.id) == ["p1"])
        #expect(list[0].role == .owner && list[0].memberCount == 3 && list[0].tint == "210" && list[0].gitRemote == "git@x:o.git")
        #expect(t.requests[0].headers["x-squeak-token"] == "tok")
        #expect(t.requests[0].url.path == "/native/ponds")
    }

    @Test func createAndRemoveSendTheContractsBodies() async throws {
        let t = PondStub(body: #"{"pond":{"id":"p9","name":"New","role":"owner","memberCount":3,"threadCount":4,"needsYou":1,"status":"active","statusLine":"s","endOffer":{"primary":"leave","words":{"menu":"m","title":"t","message":"m","button":"b"}}}}"#)
        let c = client(t)
        let pond = try await c.create(name: "New", projectId: "pr1", rootPath: "/w/new")
        #expect(pond.id == "p9")
        try await c.removeMember(pond: "p9", member: "m2")
        try await c.setRole(pond: "p9", member: "m2", role: .viewer)
        let paths = t.requests.map { "\($0.method) \($0.url.path)" }
        #expect(paths == ["POST /native/ponds", "DELETE /native/ponds/p9/members/m2", "POST /native/ponds/p9/members/m2/role"])
        func body(_ i: Int) -> NativeJSON? { t.requests[i].body.flatMap { NativeJSON.parse(String(decoding: $0, as: UTF8.self)) } }
        #expect(body(0)?["projectId"]?.string == "pr1" && body(0)?["rootPath"]?.string == "/w/new")
        #expect(body(2)?["role"]?.string == "viewer")
    }

    private static let record = #"{"id":"i1","email":"a@x.co","role":"member","state":"pending","invitedBy":"S","createdAt":1,"expiresAt":2,"settledAt":0}"#

    @Test func inviteByEmailSendsEmailsAndRoleAndReadsEachAnswer() async throws {
        let t = PondStub(body: #"{"results":[{"email":"a@x.co","ok":true,"invite":\#(Self.record)},{"email":"b@x.co","ok":false,"message":"Already a Member."}]}"#)
        let r = try await client(t).invite(pond: "p9", emails: ["a@x.co", "b@x.co"], role: .viewer)
        #expect(r.map(\.ok) == [true, false] && r[1].message == "Already a Member.")
        #expect(t.requests[0].method == "POST" && t.requests[0].url.path == "/native/ponds/p9/invites")
        let body = t.requests[0].body.flatMap { NativeJSON.parse(String(decoding: $0, as: UTF8.self)) }
        #expect(body?["role"]?.string == "viewer" && body?["emails"]?.array?.compactMap(\.string) == ["a@x.co", "b@x.co"])
    }

    @Test func joinAnswersTheFreshViewAndARefusalCarriesSentenceAndView() async throws {
        let view = #"{"id":"i1","pondId":"p1","pondName":"O","inviter":"S","state":"joined","youAreMember":true}"#
        let ok = try await client(PondStub(body: #"{"pondId":"p1","invitation":\#(view)}"#)).joinInvitation(id: "i1")
        #expect(ok?.state == .joined)
        let gone = #"{"id":"i1","pondId":"p1","pondName":"O","inviter":"S","state":"expired"}"#
        let c = client(PondStub(status: 409, body: #"{"error":"That invitation has expired.","invitation":\#(gone)}"#))
        do { _ = try await c.declineInvitation(id: "i1"); Issue.record("should throw") }
        catch let r as PondInvitationRefusal { #expect(r.sentence == "That invitation has expired." && r.invitation?.state == .expired) }
        let bare = client(PondStub(status: 409, body: #"{"error":"Not yours."}"#))
        do { _ = try await bare.joinInvitation(id: "i1"); Issue.record("should throw") }
        catch let r as PondInvitationRefusal { #expect(r.sentence == "Not yours." && r.invitation == nil) }
    }

    @Test func rotateKeySendsThePondIdTheHostDemands() async throws {
        let t = PondStub(body: #"{"ok":true}"#)
        try await client(t).rotateKey(pond: "p9")
        #expect(t.requests[0].method == "POST" && t.requests[0].url.path == "/native/ponds/p9/rotate-key")
        let body = t.requests[0].body.flatMap { NativeJSON.parse(String(decoding: $0, as: UTF8.self)) }
        #expect(body?["pondId"]?.string == "p9")
    }

    @Test func changedEventsYieldPondIdsAndNothingElse() async {
        let lines: @Sendable (HTTPRequest) -> AsyncThrowingStream<String, Error> = { _ in
            AsyncThrowingStream { c in
                for l in ["event: ping", "data: {}", "", "event: changed", #"data: {"pondId":"p1"}"#, "", "event: changed", #"data: {"pondId":"p2"}"#, ""] { c.yield(l) }
                c.finish()
            }
        }
        let stream = client(PondStub(), lines: lines).changes(sleep: { _ in try await Task.sleep(for: .seconds(60)) })
        var got: [String] = []
        for await id in stream { got.append(id); if got.count == 2 { break } }
        #expect(got == ["p1", "p2"])
    }

}
