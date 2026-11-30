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

    @Test func theClientReadsTheProjectsRolesRouteAndAProjectWeDoNotHoldHasNone() async throws {
        let t = RoleStub(body: #"{"roles":[{"name":"Reviewer","tools":["read"],"source":"pond"}],"invalid":[]}"#)
        let got = try await host(t).roles(projectId: "p 1")
        #expect(got.roles.map(\.name) == ["Reviewer"])
        #expect(t.requests[0].method == "GET" && t.requests[0].url.path == "/native/projects/p 1/roles")
        #expect(t.requests[0].headers["x-squeak-token"] == "tok")
        let none = try await host(RoleStub(status: 404, body: #"{"error":"no such project"}"#)).roles(projectId: "x")
        #expect(none.roles.isEmpty)
    }

    @Test func noRolesMeansNoChip() {
        var f = NativeNewChatForm()
        f.setModels(Self.models)
        #expect(!f.showsRoleChip)
        f.setRoles([Self.reviewer])
        #expect(f.showsRoleChip)
        f.setRoles([])
        #expect(!f.showsRoleChip && f.roleRequest == nil)
    }

    @Test func theChipReadsRoleNoneUntilOneIsChosenThenTheRoleAndItsModel() {
        var f = Self.form()
        #expect(f.roleChip.title == "Role: None" && f.roleChip.detail == nil)
        f.choose(role: "Reviewer")
        #expect(f.roleChip.title == "Reviewer" && f.roleChip.detail == "\u{00B7} Sonnet 5.5")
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

    @Test func aRoleWithoutAKnownModelKeepsTheModelAsItIs() {
        var f = Self.form()
        f.setRoles([DuckRole(name: "Plain"), DuckRole(name: "Odd", model: "moon-9")])
        f.pick(modelId: "opus-5-5-1m")
        f.choose(role: "Plain")
        #expect(f.modelId == "opus-5-5-1m" && f.chosenRole?.name == "Plain" && !f.modelPickedAfterRole)
        f.choose(role: "Odd")
        #expect(f.modelId == "opus-5-5-1m" && f.chosenRole?.name == "Odd")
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

    @Test func noneFreesTheRoleAndLeavesTheModelFreeToChoose() {
        var f = Self.form()
        f.choose(role: "Reviewer")
        f.choose(role: nil)
        #expect(f.chosenRole == nil && f.roleRequest == nil && f.roleChip.title == "Role: None")
        #expect(f.modelId == "sonnet-5-5-1m")
        f.pick(modelId: "haiku-4-5")
        #expect(f.modelId == "haiku-4-5" && f.roleRequest == nil)
    }

    @Test func aRoleTheListNoLongerHasIsDropped() {
        var f = Self.form()
        f.choose(role: "Reviewer")
        f.setRoles([Self.designer])
        #expect(f.chosenRole == nil && f.roleRequest == nil)
    }

    @Test func theRoleModelMirrorsTheDaemonsRule() {
        #expect(DuckRoleModel.resolve("SONNET-5-5-1M", in: Self.models)?.id == "sonnet-5-5-1m")
        #expect(DuckRoleModel.resolve("opus", in: Self.models)?.id == "opus-5-5-1m")
        #expect(DuckRoleModel.resolve("moon-9", in: Self.models) == nil)
        #expect(DuckRoleModel.resolve(nil, in: Self.models) == nil)
        #expect(DuckRoleModel.resolve("son", in: Self.models) == nil)
    }

    @Test func theMenuListsPondRolesThenYoursWithAMutedModelAndEffortLine() {
        let groups = DuckRoleMenu.groups([Self.reviewer, Self.designer, Self.explainer], models: Self.models)
        #expect(groups.map(\.title) == ["Pond", "Yours"])
        #expect(groups[0].rows.map(\.name) == ["Reviewer", "Designer"])
        #expect(groups[0].rows[0].meta == "Sonnet 5.5 \u{00B7} low effort")
        #expect(groups[0].rows[0].description == "Reads a change and lists what to fix")
        #expect(groups[1].rows.map(\.meta) == ["Haiku 4.5"])
        #expect(DuckRoleMenu.noneTitle == "None (any work)")
        // An empty group is not drawn; a role that names no model says it uses the current one.
        #expect(DuckRoleMenu.groups([DuckRole(name: "Mine", source: .personal)], models: Self.models).map(\.title) == ["Yours"])
        #expect(DuckRoleMenu.meta(DuckRole(name: "Plain"), models: Self.models) == "Current model")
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

    /// The views are not in this target: a source scan keeps the chip first on every chip row and the role in every start.
    @Test func theComposerDrawsTheRoleChipFirstAndSendsTheRole() throws {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<3 { root.deleteLastPathComponent() }
        let source = try String(contentsOf: root.appendingPathComponent("Sources/SqueakMac/NewThreadComposer.swift"), encoding: .utf8)
        let rows = source.components(separatedBy: "roleChip\n                agentChip").count - 1
            + source.components(separatedBy: "roleChip\n            agentChip").count - 1
        #expect(rows == 2, "both chip rows (card and classic) put the role chip before the model chip")
        #expect(source.components(separatedBy: "role: role?.name, modelPicked: role?.modelPicked ?? false").count - 1 == 3,
                "every start path that runs on this Mac sends the role")
        #expect(!source.contains("New role"), "no role editor and no New role button")
    }
}
