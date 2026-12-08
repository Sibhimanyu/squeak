import Foundation

/// A Duck's thread in the Room's panel (`GET /native/projects/:id/room/ducks/:sessionId/thread`): the daemon decides which items
/// of the Duck's chat belong (`src/native/duck-thread.ts`, ADR 0010); the Mac only draws them. Ids are stable and the list only
/// grows (a tools item's count and an ask's `open` change in place), so the feed is drawn id-stable.
public struct DuckThread: Sendable, Equatable, Decodable {
    public var sessionId: String
    public var duckName: String
    /// The Duck's chat by the one rule, as the daemon rolls it up; nil reads as idle.
    public var chatStatus: StatusRollup?
    public var items: [DuckThreadItem]
    /// The chat timeline's newest seq the thread was read at.
    public var latestSeq: Int
    /// Attention's view of this thread (its `readUpTo`, unread and divider); nil from a daemon without Attention.
    public var attention: AttentionView?

    public init(sessionId: String, duckName: String, chatStatus: StatusRollup? = nil, items: [DuckThreadItem] = [], latestSeq: Int = 0, attention: AttentionView? = nil) {
        self.sessionId = sessionId; self.duckName = duckName; self.chatStatus = chatStatus; self.items = items; self.latestSeq = latestSeq
        self.attention = attention
    }

    private enum CodingKeys: String, CodingKey { case sessionId, duckName, chatStatus, items, latestSeq, attention }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        duckName = (try? c.decode(String.self, forKey: .duckName)) ?? ""
        chatStatus = c.lenient(StatusRollup.self, .chatStatus)
        // One item this Mac cannot read (a kind from a newer daemon) is skipped, never the whole thread.
        items = ((try? c.decode([Failable<DuckThreadItem>].self, forKey: .items)) ?? []).compactMap(\.value)
        latestSeq = (try? c.decode(Int.self, forKey: .latestSeq)) ?? 0
        attention = try? c.decode(AttentionView.self, forKey: .attention)
    }
}

public enum DuckThreadKind: String, Sendable, Equatable {
    /// A message a person sent straight to this Duck's chat.
    case person
    /// The Duck's reply text.
    case duck
    /// A Room post addressed to this Duck.
    case room
    /// A run of tool steps, one item ("ran 4 tools").
    case tools
    /// The Duck's open question or approval.
    case ask
}

public struct DuckThreadAuthor: Sendable, Equatable, Decodable {
    public enum Kind: String, Sendable, Equatable { case person, duck, squeak }
    public var kind: Kind
    public var name: String
    /// The daemon says the Owner wrote it, whatever its origin (Mac, web, Cliq): drawn as "You".
    public var me: Bool
    public init(kind: Kind, name: String, me: Bool = false) { self.kind = kind; self.name = name; self.me = me }
    private enum CodingKeys: String, CodingKey { case kind, name, me }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(Kind.init(rawValue:)) ?? .person
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        me = (try? c.decode(Bool.self, forKey: .me)) ?? false
    }
}

public struct DuckThreadQuote: Sendable, Equatable, Decodable {
    public var postId: String
    public var text: String
    /// Who wrote the quoted post, when the daemon says.
    public var author: String?
    public init(postId: String, text: String, author: String? = nil) { self.postId = postId; self.text = text; self.author = author }
    private enum CodingKeys: String, CodingKey { case postId, text, author }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        postId = try c.decode(String.self, forKey: .postId)
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        author = (try? c.decodeIfPresent(String.self, forKey: .author)).flatMap { $0 }
    }
}

/// What the Mac needs to answer a Duck's question or approval through the existing path: `POST /native/requests/<requestId>`
/// with an option's `decision` (approvals and plans), or `answers` of `{ question: option text }` (a question).
public struct DuckThreadAsk: Sendable, Equatable, Decodable {
    public enum Kind: String, Sendable, Equatable { case question, approval, plan }
    public struct Option: Sendable, Equatable, Decodable, Identifiable {
        public var letter: String
        public var text: String
        public var recommended: Bool
        /// Set on an approval's or plan's options: the decision the option sends.
        public var decision: String?
        public var id: String { letter }
        public init(letter: String, text: String, recommended: Bool = false, decision: String? = nil) {
            self.letter = letter; self.text = text; self.recommended = recommended; self.decision = decision
        }
        private enum CodingKeys: String, CodingKey { case letter, text, recommended, decision }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            letter = try c.decode(String.self, forKey: .letter)
            text = (try? c.decode(String.self, forKey: .text)) ?? ""
            recommended = (try? c.decode(Bool.self, forKey: .recommended)) ?? false
            decision = (try? c.decodeIfPresent(String.self, forKey: .decision)).flatMap { $0 }
        }
    }

    public var requestId: String
    public var kind: Kind
    public var question: String
    public var format: RoomAskFormat?
    public var options: [Option]
    /// The letter of the recommended option.
    public var recommended: String?
    /// False once somebody answered, here or in the chat.
    public var open: Bool
    /// What was answered, once it is.
    public var answer: String?

    public init(requestId: String, kind: Kind, question: String, format: RoomAskFormat? = nil, options: [Option] = [], recommended: String? = nil, open: Bool = true, answer: String? = nil) {
        self.requestId = requestId; self.kind = kind; self.question = question; self.format = format; self.options = options
        self.recommended = recommended; self.open = open; self.answer = answer
    }

    private enum CodingKeys: String, CodingKey { case requestId, kind, question, format, options, recommended, open, answer }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        requestId = try c.decode(String.self, forKey: .requestId)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(Kind.init(rawValue:)) ?? .question
        question = (try? c.decode(String.self, forKey: .question)) ?? ""
        format = (try? c.decodeIfPresent(String.self, forKey: .format)).flatMap { $0 }.flatMap(RoomAskFormat.init(rawValue:))
        options = ((try? c.decode([Failable<Option>].self, forKey: .options)) ?? []).compactMap(\.value)
        recommended = (try? c.decodeIfPresent(String.self, forKey: .recommended)).flatMap { $0 }
        open = (try? c.decode(Bool.self, forKey: .open)) ?? true
        answer = (try? c.decodeIfPresent(String.self, forKey: .answer)).flatMap { $0 }
    }
}

public struct DuckThreadItem: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var kind: DuckThreadKind
    public var at: Date
    public var author: DuckThreadAuthor
    public var text: String?
    public var quote: DuckThreadQuote?
    /// A tools item's number of tool steps; its `text` is the words ("ran 4 tools").
    public var count: Int?
    public var ask: DuckThreadAsk?

    public init(id: String, kind: DuckThreadKind, at: Date, author: DuckThreadAuthor, text: String? = nil, quote: DuckThreadQuote? = nil, count: Int? = nil, ask: DuckThreadAsk? = nil) {
        self.id = id; self.kind = kind; self.at = at; self.author = author; self.text = text; self.quote = quote; self.count = count; self.ask = ask
    }

    private enum CodingKeys: String, CodingKey { case id, kind, at, author, text, quote, count, ask }
    /// `id`, `kind` and `at` are required (an item without them cannot be placed); everything else is read leniently.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        let rawKind = try c.decode(String.self, forKey: .kind)
        guard let k = DuckThreadKind(rawValue: rawKind) else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown thread item kind \(rawKind)")
        }
        kind = k
        let rawAt = try c.decode(String.self, forKey: .at)
        guard let d = DaemonDate.parse(rawAt) else {
            throw DecodingError.dataCorruptedError(forKey: .at, in: c, debugDescription: "bad date \(rawAt)")
        }
        at = d
        author = c.lenient(DuckThreadAuthor.self, .author) ?? DuckThreadAuthor(kind: .person, name: "")
        text = (try? c.decodeIfPresent(String.self, forKey: .text)).flatMap { $0 }
        quote = c.lenient(DuckThreadQuote.self, .quote)
        count = (try? c.decodeIfPresent(Int.self, forKey: .count)).flatMap { $0 }
        ask = c.lenient(DuckThreadAsk.self, .ask)
    }
}

/// What a send to a Duck's thread answers (the same answer the normal send gives).
public struct DuckThreadSendResult: Sendable, Equatable, Decodable {
    /// True when the Duck was busy and held the message (it was not steered into the running turn).
    public var queued: Bool
    public init(queued: Bool = false) { self.queued = queued }
    private enum CodingKeys: String, CodingKey { case queued }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        queued = (try? c.decode(Bool.self, forKey: .queued)) ?? false
    }
}
