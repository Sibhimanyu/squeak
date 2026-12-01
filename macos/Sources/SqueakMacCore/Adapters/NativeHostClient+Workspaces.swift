import Foundation

// The workspaces family of the host client: a project's workspaces (streams) and the pickers that start one (branches,
// pull requests, issues). Routes: `NativeRoutes` workspaces. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    private struct BranchList: Decodable { var branches: [NativeBranchChoice] }
    private struct Workspaces: Decodable { var workspaces: [NativeWorkspace] }
    private struct OneWorkspace: Decodable { var workspace: NativeWorkspace }

    /// A project's workspaces, oldest first (`GET /native/projects/<id>/workspaces`).
    public func workspaces(projectId: String) async throws -> [NativeWorkspace] {
        try await decode(Workspaces.self, try await call(NativeRoutes.workspaceList, projectId)).workspaces
    }

    /// `GET /native/projects/<id>/suggest-stream`: a name for the next stream. A host without it answers 404.
    public func suggestStream(projectId: String) async throws -> NativeStreamSuggestion {
        try await decode(NativeStreamSuggestion.self, try await call(NativeRoutes.suggestStream, projectId, timeout: 10))
    }

    /// `name`: the stream's title as typed; the host slugs it for the folder and the branch (`branch` still wins).
    public func createWorkspace(projectId: String, branch: String? = nil, name: String? = nil) async throws -> NativeWorkspace {
        var body: [String: NativeJSON] = [:]
        if let b = Self.typed(branch) { body["branch"] = .string(b) }
        if let n = Self.typed(name) { body["name"] = .string(n) }
        return try await decode(OneWorkspace.self, try await call(NativeRoutes.workspaceCreate, projectId, body: .object(body), timeout: 60)).workspace
    }

    /// A workspace from a branch, a base, a pull request or an issue; the host fetches and asks GitHub first.
    public func createWorkspace(projectId: String, from source: NativeWorkspaceSource, branch: String? = nil, name: String? = nil) async throws -> NativeCreatedWorkspace {
        var body: [String: NativeJSON] = ["from": source.json]
        if let b = Self.typed(branch) { body["branch"] = .string(b) }
        if let n = Self.typed(name) { body["name"] = .string(n) }
        return try await decode(
            NativeCreatedWorkspace.self,
            try await call(NativeRoutes.workspaceCreate, projectId, body: .object(body), timeout: 120))
    }

    /// `GET /native/projects/<id>/branches`, newest first; `fetch` runs `git fetch --prune` first (up to 20 s).
    public func branches(projectId: String, fetch: Bool = false) async throws -> [NativeBranchChoice] {
        return try await decode(BranchList.self, try await call(NativeRoutes.branchList, projectId, query: fetch ? "?fetch=1" : "", timeout: fetch ? 30 : 15)).branches
    }

    public func pulls(projectId: String) async throws -> NativePickList {
        try await decode(NativePickList.self, try await call(NativeRoutes.pullList, projectId, timeout: 20))
    }

    public func issues(projectId: String) async throws -> NativePickList {
        try await decode(NativePickList.self, try await call(NativeRoutes.issueList, projectId, timeout: 20))
    }
}
