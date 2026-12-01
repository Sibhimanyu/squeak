import Foundation

// The backlog family of the host client: a project's backlog items and its routines (prompts that start a chat on a schedule).
// Routes: `NativeRoutes` backlog. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    private struct BacklogList: Decodable { var backlog: [NativeBacklogItem] }
    private struct OneBacklog: Decodable { var item: NativeBacklogItem }
    private struct RoutineList: Decodable { var routines: [NativeRoutine] }
    private struct OneRoutine: Decodable { var routine: NativeRoutine }

    public func backlog(projectId: String) async throws -> [NativeBacklogItem] {
        try await decode(BacklogList.self, try await call(NativeRoutes.backlogList, projectId)).backlog
    }

    public func addBacklog(projectId: String, prompt: String) async throws -> NativeBacklogItem {
        try await decode(OneBacklog.self, try await call(
            NativeRoutes.backlogAdd, projectId, body: .object(["prompt": .string(prompt)]))).item
    }

    public func removeBacklog(id: String) async throws {
        _ = try await call(NativeRoutes.backlogRemove, id)
    }

    public func routines(projectId: String) async throws -> [NativeRoutine] {
        try await decode(RoutineList.self, try await call(NativeRoutes.routineList, projectId)).routines
    }

    public func addRoutine(projectId: String, _ draft: NativeRoutineDraft) async throws -> NativeRoutine {
        try await decode(OneRoutine.self, try await call(NativeRoutes.routineAdd, projectId, body: draft.json)).routine
    }

    public func setRoutineEnabled(id: String, _ enabled: Bool) async throws -> NativeRoutine {
        try await decode(OneRoutine.self, try await call(
            NativeRoutes.routineEnable, id, body: .object(["enabled": .bool(enabled)]))).routine
    }

    public func removeRoutine(id: String) async throws {
        _ = try await call(NativeRoutes.routineRemove, id)
    }

    public func runRoutine(id: String) async throws {
        _ = try await call(NativeRoutes.routineRun, id, body: .object([:]), timeout: 120)
    }
}
