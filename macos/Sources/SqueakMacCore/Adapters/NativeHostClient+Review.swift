import Foundation

// The review family of the host client: the questions an agent waits on (requests), the allow rules a chat keeps, and the
// review comments. Routes: `NativeRoutes` review. Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    private struct Requests: Decodable { var requests: [NativeRequest] }
    private struct Rules: Decodable { var rules: [NativeRule] }
    private struct Comments: Decodable { var comments: [NativeComment] }
    private struct OneComment: Decodable { var comment: NativeComment }

    public func respond(requestId: String, allow: Bool, message: String? = nil, answers: NativeJSON? = nil) async throws {
        var body: [String: NativeJSON] = ["decision": .string(allow ? "allow" : "deny")]
        if let message { body["message"] = .string(message) }
        if let answers { body["answers"] = answers }
        let scope = "answer|\(requestId)|\(ActionKeyStore.fingerprint(.object(body)))"
        _ = try await keyed(scope) { key in
            var keyed = body
            keyed["key"] = .string(key)
            return try await call(NativeRoutes.requestRespond, requestId, body: .object(keyed))
        }
    }

    /// Allows the request and keeps an allow rule for the chat (`scope: "session"`). A host without it answers 400.
    public func allowForSession(requestId: String) async throws {
        _ = try await call(
            NativeRoutes.requestRespond, requestId,
            body: .object(["decision": .string("allow"), "scope": .string("session")]))
    }

    /// Allows the request and every edit for the rest of the chat (`decision: allowEditsForChat`). 400 when the
    /// request is not a file edit or the host is older: the caller falls back to allow once.
    public func allowEditsForChat(requestId: String) async throws {
        _ = try await call(
            NativeRoutes.requestRespond, requestId,
            body: .object(["decision": .string("allowEditsForChat")]))
    }

    /// The chat's allow rules, oldest first; nil when the host does not have the route (404).
    public func rules(id: NativeSessionId) async throws -> [NativeRule]? {
        do { return try await decode(Rules.self, try await call(NativeRoutes.ruleList, id)).rules }
        catch NativeHostError.http(404, _) { return nil }
    }

    public func removeRule(id: NativeSessionId, ruleId: String) async throws {
        _ = try await call(NativeRoutes.ruleRemove, id, ruleId)
    }

    public func openRequests(id: NativeSessionId) async throws -> [NativeRequest] {
        try await decode(Requests.self, try await call(NativeRoutes.requestList, id)).requests
    }

    /// The chat's open review comments (optionally one file's), in file and line order.
    public func comments(id: NativeSessionId, file: String? = nil) async throws -> [NativeComment] {
        var query = ""
        if let file, let q = file.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) { query = "?file=\(q)" }
        return try await decode(Comments.self, try await call(NativeRoutes.commentList, id, query: query)).comments
    }

    @discardableResult
    public func addComment(id: NativeSessionId, file: String, line: Int, body: String) async throws -> NativeComment {
        let data = try await call(
            NativeRoutes.commentAdd, id,
            body: .object(["file": .string(file), "line": .number(Double(line)), "body": .string(body)]))
        return try decode(OneComment.self, data).comment
    }

    public func resolveComment(id: NativeSessionId, commentId: String) async throws {
        _ = try await call(NativeRoutes.commentResolve, id, commentId, body: .object([:]))
    }
}
