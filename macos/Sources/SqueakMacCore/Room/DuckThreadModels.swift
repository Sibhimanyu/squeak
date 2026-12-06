import Foundation

// Lane R stand-in for lane D's models: the daemon's Duck thread (`GET /native/projects/:id/room/ducks/:sessionId/thread`).
// The manager drops this file for D's at merge; names and shapes are the agreed ones.

public struct DuckThreadAuthor: Sendable, Equatable, Decodable {
    public var kind: String
    public var name: String
    public init(kind: String, name: String) { self.kind = kind; self.name = name }
}

public struct DuckThreadQuote: Sendable, Equatable, Decodable {
    public var postId: String
    public var text: String
    public init(postId: String, text: String) { self.postId = postId; self.text = text }
}

public struct DuckThreadAskOption: Sendable, Equatable, Decodable {
    public var label: String
    public var recommended: Bool
    public init(label: String, recommended: Bool = false) { self.label = label; self.recommended = recommended }
    private enum CodingKeys: String, CodingKey { case label, recommended }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        recommended = c.lenient(Bool.self, .recommended) ?? false
    }
}

public struct DuckThreadAsk: Sendable, Equatable, Decodable {
    public var requestId: String
    /// "question" or "approval".
    public var kind: String
    public var question: String
    public var options: [DuckThreadAskOption]
    public var open: Bool
    public init(requestId: String, kind: String, question: String, options: [DuckThreadAskOption], open: Bool) {
        self.requestId = requestId; self.kind = kind; self.question = question; self.options = options; self.open = open
    }
}

public struct DuckThreadItem: Sendable, Equatable, Identifiable, Decodable {
    public enum Kind: String, Sendable, Equatable, Decodable { case person, duck, room, tools, ask }
    public var id: String
    public var kind: Kind
    public var at: Int64
    public var author: DuckThreadAuthor?
    public var text: String?
    public var quote: DuckThreadQuote?
    public var count: Int?
    public var ask: DuckThreadAsk?

    public init(
        id: String, kind: Kind, at: Int64 = 0, author: DuckThreadAuthor? = nil, text: String? = nil, quote: DuckThreadQuote? = nil,
        count: Int? = nil, ask: DuckThreadAsk? = nil
    ) {
        self.id = id; self.kind = kind; self.at = at; self.author = author; self.text = text; self.quote = quote; self.count = count; self.ask = ask
    }

    private enum CodingKeys: String, CodingKey { case id, kind, at, author, text, quote, count, ask }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = try c.decode(Kind.self, forKey: .kind)
        at = c.lenient(Int64.self, .at) ?? 0
        author = c.lenient(DuckThreadAuthor.self, .author)
        text = c.lenient(String.self, .text)
        quote = c.lenient(DuckThreadQuote.self, .quote)
        count = c.lenient(Int.self, .count)
        ask = c.lenient(DuckThreadAsk.self, .ask)
    }
}

public struct DuckThread: Sendable, Equatable, Decodable {
    public var sessionId: String
    public var duckName: String
    public var chatStatus: StatusRollup?
    public var items: [DuckThreadItem]
    public var latestSeq: Int

    public init(sessionId: String, duckName: String, chatStatus: StatusRollup? = nil, items: [DuckThreadItem] = [], latestSeq: Int = 0) {
        self.sessionId = sessionId; self.duckName = duckName; self.chatStatus = chatStatus; self.items = items; self.latestSeq = latestSeq
    }

    private enum CodingKeys: String, CodingKey { case sessionId, duckName, chatStatus, items, latestSeq }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        duckName = c.lenient(String.self, .duckName) ?? ""
        chatStatus = c.lenient(StatusRollup.self, .chatStatus)
        items = (c.lenient([Failable<DuckThreadItem>].self, .items) ?? []).compactMap(\.value)
        latestSeq = c.lenient(Int.self, .latestSeq) ?? 0
    }
}

extension RoomClient {
    /// The Duck's thread (nil from a host without the route).
    public func duckThread(projectId: String, sessionId: String) async throws -> DuckThread? {
        do {
            let data = try await host.call("GET", duckThreadPath(projectId, sessionId), timeout: 15)
            do { return try JSONDecoder().decode(DuckThread.self, from: data) } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    /// Writes into the Duck's own chat from its thread; `quotePostId` quotes a Room message. Answers the thread as it now is when the
    /// host sends it, else nil.
    @discardableResult
    public func sendToDuckThread(projectId: String, sessionId: String, text: String, quotePostId: String? = nil) async throws -> DuckThread? {
        var fields: [String: NativeJSON] = ["text": .string(text)]
        if let quotePostId { fields["quotePostId"] = .string(quotePostId) }
        let data = try await host.call("POST", duckThreadPath(projectId, sessionId), body: .object(fields), timeout: 20, maybeSent: true)
        return try? JSONDecoder().decode(DuckThread.self, from: data)
    }

    private func duckThreadPath(_ projectId: String, _ sessionId: String) -> String {
        "/native/projects/\(NativeHostClient.id(projectId))/room/ducks/\(NativeHostClient.id(sessionId))/thread"
    }
}
