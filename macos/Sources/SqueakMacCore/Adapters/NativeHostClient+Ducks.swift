import Foundation

// The ducks family of the host client: ducks, their ducklings (background helpers) and the roles a pond offers.
// Routes: `NativeRoutes` ducks. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    /// One duckling of a chat, for the side panel. nil when the host predates the route or no longer has the task (404).
    public func duckling(sessionId: NativeSessionId, taskId: String) async throws -> DucklingDetail? {
        guard SubagentFeedPresentation.isValidTaskId(taskId) else { return nil }
        do { return try await decode(DucklingDetail.self, try await call(NativeRoutes.ducklingOne, sessionId, taskId)) }
        catch NativeHostError.http(404, _) { return nil }
    }

    /// Cancels one background helper (a Duck's own wait): the host stops that task and its notification ends the entry.
    public func stopDuckling(sessionId: NativeSessionId, taskId: String) async throws {
        guard SubagentFeedPresentation.isValidTaskId(taskId) else { return }
        _ = try await call(NativeRoutes.ducklingStop, sessionId, taskId, body: .object([:]))
    }

    /// Ducks mode: moves a duck (branch off, work with another duck or branch, back to main). The host starts a fresh chat for
    /// the same duck in the new place and answers with its id. A host without the route says 404.
    public func placeDuck(id duckId: String, place: DuckPlace, message: String? = nil) async throws -> String {
        var body: [String: NativeJSON] = ["place": place.json]
        if let m = message?.trimmingCharacters(in: .whitespacesAndNewlines), !m.isEmpty { body["message"] = .string(m) }
        let data = try await call(NativeRoutes.duckPlace, duckId, body: .object(body), timeout: 30)
        guard let sid = (try? JSONDecoder().decode(NativeJSON.self, from: data))?["sessionId"]?.string, !sid.isEmpty else { throw NativeHostError.badResponse }
        return sid
    }

    /// "Delete Duck": `DELETE /native/ducks/<id>` removes the duck for good (its chats stay in history, archived). The host
    /// refuses with 409 while one of its chats is working or waiting on you.
    public func deleteDuck(id duckId: String) async throws {
        _ = try await call(NativeRoutes.duckDelete, duckId, timeout: 15)
    }

    /// Opens or closes a Duck, the one call every Duck tab close or reopen goes through (the strip's close, the menus, ⌘W and
    /// the roster's Reopen): `POST /native/ducks/<id>/state { open }`. Answers the Duck as the host now has it (nil when the
    /// answer carries none). Only the Host Mac makes this call; a joined Pond's close is local.
    @discardableResult
    public func setDuckOpen(_ duckId: String, open: Bool) async throws -> PondDuck? {
        struct R: Decodable { var duck: PondDuck? }
        let data = try await call(NativeRoutes.duckState, duckId, body: .object(["open": .bool(open)]), timeout: 15, maybeSent: true)
        return try? JSONDecoder().decode(R.self, from: data).duck
    }

    /// The Duck roles a Pond offers (22.8): its own files first, then the person's. A project this Mac does not hold (404) has none.
    public func roles(projectId: String) async throws -> DuckRoleList {
        do { return try await decode(DuckRoleList.self, try await call(NativeRoutes.projectRoles, projectId)) }
        catch NativeHostError.http(404, _) { return DuckRoleList() }
    }

    /// The setup this Pond last started a Duck with; nil until one was chosen, or when the host predates the route (404).
    public func modelSetup(projectId: String) async throws -> RememberedSetup? {
        do { return try await decode(RememberedSetupBody.self, try await call(NativeRoutes.modelSetupGet, projectId)).setup }
        catch NativeHostError.http(404, _) { return nil }
    }

    /// Remembers the setup a Duck was just started with, for the next one in this Pond. Best effort: the caller ignores a failure.
    public func rememberModelSetup(projectId: String, _ setup: RememberedSetup?) async throws {
        _ = try await call(NativeRoutes.modelSetupSet, projectId, body: .object(["setup": setup.flatMap { s in
            (try? JSONEncoder().encode(s)).flatMap { try? JSONDecoder().decode(NativeJSON.self, from: $0) } } ?? .null]))
    }

    /// The two start-request fields a role adds; nothing is sent without a role.
    public static func addRole(_ body: inout [String: NativeJSON], role: String?, modelPicked: Bool) {
        guard let role, !role.isEmpty else { return }
        body["role"] = .string(role)
        if modelPicked { body["modelPicked"] = .bool(true) }
    }
}
