import Foundation

// The memory family of the host client: a Pond's Memory, one entry at a time (spec 10), and "the Owner opened it".
// Routes: `NativeRoutes` memory. Must not name a path: every call goes through a `NativeRoutes` entry.

/// What the Memory list needs from the host; `NativeHostClient` is the real one, tests bring a recorder.
public protocol MemoryHost: Sendable {
    func memory(projectId: String) async throws -> NativeMemory
    func addMemory(projectId: String, text: String) async throws -> NativeMemory.Entry
    func editMemory(projectId: String, entryId: String, text: String) async throws -> NativeMemory.Entry
    func deleteMemory(projectId: String, entryId: String) async throws
    func markMemorySeen(projectId: String) async throws
    /// Add under a topic (the Owner's "Add here"). A host that cannot file adds it plain.
    func addMemory(projectId: String, text: String, topic: String) async throws -> NativeMemory.Entry
    /// Move an entry to another topic (text and author unchanged).
    func moveMemory(projectId: String, entryId: String, topic: String) async throws -> NativeMemory.Entry
}

extension MemoryHost {
    public func addMemory(projectId: String, text: String, topic: String) async throws -> NativeMemory.Entry {
        try await addMemory(projectId: projectId, text: text)
    }
    public func moveMemory(projectId: String, entryId: String, topic: String) async throws -> NativeMemory.Entry {
        throw NativeHostError.http(501, "This host cannot move Memory entries.")
    }
}

extension NativeHostClient {
    private struct OneEntry: Decodable { var entry: NativeMemory.Entry }

    public func memory(projectId: String) async throws -> NativeMemory {
        try await decode(NativeMemory.self, try await call(NativeRoutes.memoryList, projectId))
    }

    public func addMemory(projectId: String, text: String) async throws -> NativeMemory.Entry {
        try await decode(OneEntry.self, try await call(NativeRoutes.memoryAdd, projectId, body: .object(["text": .string(text)]))).entry
    }

    public func addMemory(projectId: String, text: String, topic: String) async throws -> NativeMemory.Entry {
        try await decode(OneEntry.self, try await call(
            NativeRoutes.memoryAdd, projectId, body: .object(["text": .string(text), "topic": .string(topic)]))).entry
    }

    public func moveMemory(projectId: String, entryId: String, topic: String) async throws -> NativeMemory.Entry {
        try await decode(OneEntry.self, try await call(
            NativeRoutes.memoryEdit, projectId, entryId, body: .object(["topic": .string(topic)]))).entry
    }

    public func editMemory(projectId: String, entryId: String, text: String) async throws -> NativeMemory.Entry {
        try await decode(OneEntry.self, try await call(
            NativeRoutes.memoryEdit, projectId, entryId, body: .object(["text": .string(text)]))).entry
    }

    public func deleteMemory(projectId: String, entryId: String) async throws {
        _ = try await call(NativeRoutes.memoryDelete, projectId, entryId)
    }

    /// The person opened Memory: the daemon clears this Pond's new-entries count for them.
    public func markMemorySeen(projectId: String) async throws {
        _ = try await call(NativeRoutes.memorySeen, projectId, body: .object([:]))
    }
}

extension NativeHostClient: MemoryHost {}
