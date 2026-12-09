import Foundation
import Testing
@testable import SqueakMacCore

private final class RoleStub: HTTPTransport, @unchecked Sendable {
    var status: Int, body: String
    private(set) var requests: [HTTPRequest] = []
    init(status: Int = 200, body: String = "{}") { self.status = status; self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        requests.append(request)
        return HTTPResponse(status: status, body: Data(body.utf8))
    }
}

private func host(_ t: RoleStub) -> NativeHostClient {
    NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" })
}

/// Spec 22, slice 22.8: the role picker's list, chip and request. The daemon is the source of truth for a role's model; the
/// Mac only mirrors the list and the choice.
@Suite("Duck roles picker")
struct DuckRolesTests {
    static let models = [
        DaemonChatModel(id: "opus-5-5-1m", agent: "claude", label: "Opus 5.5 · 1M", levels: ["low", "medium", "high"], defaultLevel: "medium"),
        DaemonChatModel(id: "sonnet-5-5-1m", agent: "claude", label: "Sonnet 5.5 · 1M", levels: ["low", "medium", "high"], defaultLevel: "medium"),
        DaemonChatModel(id: "haiku-4-5", agent: "claude", label: "Haiku 4.5", levels: [], defaultLevel: nil),
    ]
    static let reviewer = DuckRole(name: "Reviewer", description: "Reads a change and lists what to fix", model: "sonnet", effort: "low",
                                   tools: ["read", "squeak"], source: .pond)
    static let designer = DuckRole(name: "Designer", description: "Makes screens", model: "opus-5-5-1m", effort: "high", source: .pond)
    static let explainer = DuckRole(name: "Explainer", description: "Walks through code", model: "haiku-4-5", source: .personal)

    static func form() -> NativeNewChatForm {
        var f = NativeNewChatForm()
        f.setModels(models)
        f.setRoles([reviewer, designer, explainer])
        return f
    }

    @Test func theRoleListDecodesAndLeavesTheInvalidFilesOut() throws {
        let json = #"""
        {"roles":[
          {"name":"Reviewer","description":"Reads a change","model":"sonnet-5-5-1m","effort":"low","tools":["read","squeak"],"source":"pond"},
          {"name":"Mine","description":"","model":null,"effort":null,"tools":["read"],"source":"personal"},
          {"description":"no name"}],
         "invalid":[{"file":".squeak/roles/bad.md","reason":"it has no name"}]}
        """#
        let list = try JSONDecoder().decode(DuckRoleList.self, from: Data(json.utf8))
        #expect(list.roles.map(\.name) == ["Reviewer", "Mine"])
        #expect(list.roles[0].model == "sonnet-5-5-1m" && list.roles[0].effort == "low" && list.roles[0].tools == ["read", "squeak"])
        #expect(list.roles[0].source == .pond && list.roles[1].source == .personal)
        #expect(list.roles[1].model == nil && list.roles[1].effort == nil)
    }

    @Test func choosingARoleSetsTheModelAndEffortFromTheRole() {
        var f = Self.form()
        f.choose(role: "Reviewer")
        #expect(f.modelId == "sonnet-5-5-1m" && f.effort == "low")
        f.choose(role: "Designer")
        #expect(f.modelId == "opus-5-5-1m" && f.effort == "high")
        // A role with a model that takes no effort levels.
        f.choose(role: "Explainer")
        #expect(f.modelId == "haiku-4-5" && f.effort == nil)
    }

    @Test func aModelPickedByHandKeepsTheRoleAndChangesTheModel() {
        var f = Self.form()
        f.choose(role: "Reviewer")
        #expect(f.roleRequest?.name == "Reviewer" && f.roleRequest?.modelPicked == false)
        f.pick(modelId: "opus-5-5-1m")
        #expect(f.chosenRole?.name == "Reviewer" && f.modelId == "opus-5-5-1m")
        #expect(f.roleChip.title == "Reviewer" && f.roleChip.detail == "\u{00B7} Opus 5.5")
        #expect(f.roleRequest?.name == "Reviewer" && f.roleRequest?.modelPicked == true)
        // Picking the role's own model again is not "by hand".
        f.pick(modelId: "sonnet-5-5-1m")
        #expect(f.roleRequest?.modelPicked == false)
    }

    @Test func aRoleTheListNoLongerHasIsDropped() {
        var f = Self.form()
        f.choose(role: "Reviewer")
        f.setRoles([Self.designer])
        #expect(f.chosenRole == nil && f.roleRequest == nil)
    }

    @Test func theStartRequestCarriesTheRoleAndWhetherTheModelIsTheirs() async throws {
        let t = RoleStub(body: #"{"session":{"id":"s1","agent":"claude","model":"m","permissionMode":"default","status":"idle","cwd":"/x","createdAt":"2026-01-01T00:00:00Z","updatedAt":"2026-01-01T00:00:00Z"}}"#)
        func body(_ i: Int) -> NativeJSON? { t.requests[i].body.flatMap { NativeJSON.parse(String(decoding: $0, as: UTF8.self)) } }
        _ = try? await host(t).createSession(NativeNewSession(agent: "claude", model: "sonnet-5-5-1m", projectId: "p1", text: "look", role: "Reviewer"))
        _ = try? await host(t).createSession(NativeNewSession(agent: "claude", model: "opus-5-5-1m", projectId: "p1", text: "look", role: "Reviewer", modelPicked: true))
        _ = try? await host(t).createSession(NativeNewSession(agent: "claude", model: "opus-5-5-1m", projectId: "p1", text: "look"))
        #expect(body(0)?["role"]?.string == "Reviewer" && body(0)?["modelPicked"] == nil)
        #expect(body(1)?["role"]?.string == "Reviewer" && body(1)?["modelPicked"]?.bool == true)
        #expect(body(2)?["role"] == nil && body(2)?["modelPicked"] == nil)
    }

    @Test func aPondThreadStartCarriesTheRoleToo() async throws {
        let t = RoleStub(status: 201, body: "{}")
        _ = try await PondsClient(host: host(t)).startThread(pond: "p1", text: "look", agent: "claude", model: "opus-5-5-1m", role: "Reviewer", modelPicked: true)
        _ = try await PondsClient(host: host(t)).startThread(pond: "p1", text: "look", agent: "claude", model: "opus-5-5-1m")
        func body(_ i: Int) -> NativeJSON? { t.requests[i].body.flatMap { NativeJSON.parse(String(decoding: $0, as: UTF8.self)) } }
        #expect(body(0)?["role"]?.string == "Reviewer" && body(0)?["modelPicked"]?.bool == true)
        #expect(body(1)?["role"] == nil)
    }

}
