import Foundation

// The values of Squeak's own session host (`squeakd host`, src/native/server.ts): what it sends and what the Mac sends it.
// Values only: no request is made here (the routes are `NativeHostRoutes.swift`, the calls `NativeHostClient*.swift`).

/// A JSON value from the host: message payloads are the agent's own shapes, read by `NativeTranscript`.
public indirect enum NativeJSON: Sendable, Equatable, Codable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([NativeJSON])
    case object([String: NativeJSON])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([NativeJSON].self) { self = .array(a) }
        else if let o = try? c.decode([String: NativeJSON].self) { self = .object(o) }
        else { self = .null }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    public static func parse(_ json: String) -> NativeJSON? {
        try? JSONDecoder().decode(NativeJSON.self, from: Data(json.utf8))
    }

    public subscript(key: String) -> NativeJSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    public var string: String? { if case .string(let s) = self { return s }; return nil }
    public var bool: Bool? { if case .bool(let b) = self { return b }; return nil }
    public var array: [NativeJSON]? { if case .array(let a) = self { return a }; return nil }
    public var object: [String: NativeJSON]? { if case .object(let o) = self { return o }; return nil }
    public var int: Int? { if case .number(let n) = self, n.isFinite { return Int(n) }; return nil }
    public var double: Double? { if case .number(let n) = self, n.isFinite { return n }; return nil }
    public var isNull: Bool { if case .null = self { return true }; return false }
}

public struct NativeSession: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var workspaceId: String?
    public var cwd: String
    /// `claude` or `codex`.
    public var agent: String
    public var agentSessionId: String?
    public var title: String?
    public var model: String
    public var effort: String?
    public var permissionMode: String
    /// idle, working, awaiting_approval, awaiting_plan, awaiting_answer, stopping, error.
    public var status: String
    public var createdAt: Date?
    public var updatedAt: Date?
    public var lastTurnEndedAt: Date?
    public var prunedThrough: Int
    /// Background tasks the host says are running (`background: {count}`); nil on a host that does not say.
    public var backgroundCount: Int?
    /// Background helpers, when the host speaks the ducklings contract.
    public var ducklings: DucklingSet?
    /// The host says background helpers keep the chat working although its turn ended (its rule, `helpersKeepWorking`); false when the host sends none.
    public var helpersWorking: Bool = false
    /// The host says only a duckling works in this working chat (Claude waits on it); nil when the host sends none.
    public var ducklingsOnly: Bool? { ducklings?.onlyDucklings }
    /// The host says the chat is very large (slow, may fail); false when the host sends none.
    public var isLarge: Bool = false
    /// With `isLarge`: auto-compaction is on, so the chat compacts itself soon.
    public var largeCompacting: Bool = false
    /// Context tokens at which the chat compacts itself: .none = the host did not say, .some(nil) = automatic compaction is off.
    public var autoCompactAt: Int?? = .none
    /// The last turn failed in a way "Try again" can resend; false when the host sends none.
    public var retryable: Bool = false
    /// The host says the chat's folder is gone from disk (a removed Stream); nil when it is there or when the host sends none.
    public var streamMissing: StreamMissing?
    /// Tokens in the chat's context and the model's window (`context: {used, limit, percent}`); nil when the host does not know.
    public var contextTokens: Int?
    public var contextLimit: Int?
    /// When the person archived the chat; nil in the list (and from a host that predates archiving).
    public var archivedAt: Date?
    /// The host's own word for the chat's branch and duck (flag `ducksOwnBranch`). The daemon's `/state` carries no
    /// `duckId`, so the host's list is where the Mac learns it.
    public var branch: String?
    public var duckId: String?
    /// The chat's Duck's colour seed; nil for a chat with no Duck.
    public var colourSeed: String?
    /// While the chat is failed: when the person opened or dismissed that failure (the host's `errorSeenAt`); nil until then.
    public var errorSeenAt: Date?
    /// The failure's own words (`needsYou.text`, the host's one rule); nil when the host sent none.
    public var failureText: String?
    /// The daemon's worded sidebar caption for the row; nil when it sends none.
    public var caption: String?
    /// The host's one rule for the chat's status (`chatStatus`); nil on the reply that creates, forks or hands off a chat.
    public var chatStatus: ChatStatus?

    enum CodingKeys: String, CodingKey {
        case branch, duckId, colourSeed, errorSeenAt, needsYou, chatStatus, caption
        case id, workspaceId, cwd, agent, agentSessionId, title, model, effort, permissionMode, status
        case createdAt, updatedAt, lastTurnEndedAt, prunedThrough, background, context, ducklings, archivedAt, helpersWorking, large, retryable, autoCompactAt, streamMissing
    }

    private struct NeedsYouNote: Decodable { var reason: String?; var text: String? }
    private struct Background: Decodable { var count: Int? }
    private struct Context: Decodable { var used: Int?; var limit: Int? }
    private struct Large: Decodable { var reason: String?; var compacting: Bool? }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        workspaceId = c.lenient(String.self, .workspaceId)
        cwd = c.lenient(String.self, .cwd) ?? ""
        agent = c.lenient(String.self, .agent) ?? "claude"
        agentSessionId = c.lenient(String.self, .agentSessionId)
        title = c.lenient(String.self, .title)
        model = c.lenient(String.self, .model) ?? ""
        effort = c.lenient(String.self, .effort)
        permissionMode = c.lenient(String.self, .permissionMode) ?? "default"
        status = c.lenient(String.self, .status) ?? "idle"
        createdAt = c.lenient(String.self, .createdAt).flatMap(DaemonDate.parse)
        updatedAt = c.lenient(String.self, .updatedAt).flatMap(DaemonDate.parse)
        lastTurnEndedAt = c.lenient(String.self, .lastTurnEndedAt).flatMap(DaemonDate.parse)
        prunedThrough = c.lenient(Int.self, .prunedThrough) ?? 0
        archivedAt = c.lenient(String.self, .archivedAt).flatMap(DaemonDate.parse)
        branch = c.lenient(String.self, .branch)
        duckId = c.lenient(String.self, .duckId)
        colourSeed = c.lenient(String.self, .colourSeed)
        errorSeenAt = c.lenient(String.self, .errorSeenAt).flatMap(DaemonDate.parse)
        failureText = c.lenient(NeedsYouNote.self, .needsYou)?.text
        chatStatus = c.lenient(ChatStatus.self, .chatStatus)
        caption = DuckRowCaption.clean(c.lenient(String.self, .caption))
        backgroundCount = c.lenient(Background.self, .background)?.count
        ducklings = c.lenient(DucklingSet.self, .ducklings)
        helpersWorking = c.lenient(Bool.self, .helpersWorking) ?? false
        let large = c.lenient(Large.self, .large)
        isLarge = large != nil
        largeCompacting = large?.compacting ?? false
        if c.contains(.autoCompactAt) { autoCompactAt = .some(c.lenient(Int.self, .autoCompactAt)) }
        retryable = c.lenient(Bool.self, .retryable) ?? false
        streamMissing = c.lenient(StreamMissing.self, .streamMissing)
        let ctx = c.lenient(Context.self, .context)
        contextTokens = ctx?.used
        contextLimit = ctx?.limit
    }

    public init(
        id: String, cwd: String = "", agent: String = "claude", title: String? = nil, model: String = "", effort: String? = nil,
        permissionMode: String = "default", status: String = "idle", workspaceId: String? = nil, updatedAt: Date? = nil,
        lastTurnEndedAt: Date? = nil, backgroundCount: Int? = nil,
        contextTokens: Int? = nil, contextLimit: Int? = nil, ducklings: DucklingSet? = nil, archivedAt: Date? = nil, helpersWorking: Bool = false,
        chatStatus: ChatStatus? = nil
    ) {
        self.helpersWorking = helpersWorking
        self.chatStatus = chatStatus
        self.archivedAt = archivedAt
        self.ducklings = ducklings
        self.contextTokens = contextTokens; self.contextLimit = contextLimit
        self.backgroundCount = backgroundCount
        self.id = id; self.cwd = cwd; self.agent = agent; self.title = title; self.model = model; self.effort = effort
        self.permissionMode = permissionMode; self.status = status; self.workspaceId = workspaceId
        self.updatedAt = updatedAt; self.lastTurnEndedAt = lastTurnEndedAt
        agentSessionId = nil; createdAt = nil; prunedThrough = 0
    }
}

/// One stored row: the agent's own message, verbatim in `payload`.
public struct NativeMessage: Sendable, Equatable, Decodable {
    public var seq: Int
    public var sessionId: String
    /// user, agent or system.
    public var role: String
    /// `user/text`, `assistant`, `user`, `result/success`, `item/commandExecution`, `system/error` ...
    public var kind: String
    public var payload: NativeJSON
    public var createdAt: Date?
    /// Who wrote it, when the host records it (a person in a shared chat); nil on older rows.
    public var author: NativeAuthor?

    enum CodingKeys: String, CodingKey { case seq, sessionId, role, kind, payload, createdAt, author }

    public init(seq: Int, sessionId: String = "s", role: String, kind: String, payload: NativeJSON, createdAt: Date? = nil, author: NativeAuthor? = nil) {
        self.author = author
        self.seq = seq; self.sessionId = sessionId; self.role = role; self.kind = kind; self.payload = payload; self.createdAt = createdAt
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seq = try c.decode(Int.self, forKey: .seq)
        sessionId = c.lenient(String.self, .sessionId) ?? ""
        role = c.lenient(String.self, .role) ?? "agent"
        kind = c.lenient(String.self, .kind) ?? ""
        payload = c.lenient(NativeJSON.self, .payload) ?? .null
        createdAt = c.lenient(String.self, .createdAt).flatMap(DaemonDate.parse)
        author = c.lenient(NativeAuthor.self, .author)
    }
}

public struct NativeAuthor: Sendable, Equatable, Decodable {
    public var id: String
    public var name: String
    /// Who this is (21.8). Absent on an author written before 21.8, which is a person (a pond member).
    public var kind: ChatAuthorKind?

    enum CodingKeys: String, CodingKey { case id, name, kind }

    public init(id: String, name: String = "", kind: ChatAuthorKind? = nil) { self.id = id; self.name = name; self.kind = kind }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? ""
        kind = c.lenient(String.self, .kind).flatMap(ChatAuthorKind.init(rawValue:))
    }
}

/// A question the agent is waiting on a person for: a tool, a plan, an AskUserQuestion, a Codex command or file change.
/// One allow rule a chat keeps after "Allow for this session" (`GET /native/sessions/<id>/rules`).
public struct NativeRule: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    /// `tool` (every use of a tool), `bash-exact` (one command), anything else a command prefix.
    public var kind: String
    public var value: String

    public init(id: String, kind: String, value: String) { self.id = id; self.kind = kind; self.value = value }

    enum CodingKeys: String, CodingKey { case id, kind, value }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        kind = c.lenient(String.self, .kind) ?? ""
        value = c.lenient(String.self, .value) ?? ""
    }

    /// The host's own wording (`describeRule`): a tool by name, an exact command as is, a prefix with an ellipsis.
    public var text: String {
        switch kind {
        case "tool": "\(value) (any use)"
        case "bash-exact": value
        case "edits": "File edits inside this workspace"
        default: "\(value) …"
        }
    }
}

/// One review comment in the host's single list for a chat's workspace (the person's, or an agent's `author`).
public struct NativeComment: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var file: String
    public var line: Int
    public var body: String
    /// "user", or "agent:<session id>".
    public var author: String

    public init(id: String, file: String, line: Int, body: String, author: String) {
        self.id = id; self.file = file; self.line = line; self.body = body; self.author = author
    }

    public var isAgent: Bool { author.hasPrefix("agent:") }
}

public struct NativeRequest: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var sessionId: String
    /// tool, plan, question, command, file_change.
    public var kind: String
    /// Claude: `toolName`, `input` (a plan's text is `input.plan`, a question's `input.questions`), `title`,
    /// `description`, `blockedPath`. Codex: the app-server request's params (`command`, `cwd`, `reason`, `item`).
    public var payload: NativeJSON
    public var createdAt: Date?
    /// Who answered it (21.8), once it is answered; nil while it waits and on a request answered before 21.8.
    public var approver: NativeAuthor?

    enum CodingKeys: String, CodingKey { case id, sessionId, kind, payload, createdAt, resolution }
    private enum ResolutionKeys: String, CodingKey { case approver }

    public init(id: String, sessionId: String = "s", kind: String, payload: NativeJSON, createdAt: Date? = nil, approver: NativeAuthor? = nil) {
        self.id = id; self.sessionId = sessionId; self.kind = kind; self.payload = payload; self.createdAt = createdAt; self.approver = approver
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sessionId = c.lenient(String.self, .sessionId) ?? ""
        kind = c.lenient(String.self, .kind) ?? "tool"
        payload = c.lenient(NativeJSON.self, .payload) ?? .null
        createdAt = c.lenient(String.self, .createdAt).flatMap(DaemonDate.parse)
        approver = (try? c.nestedContainer(keyedBy: ResolutionKeys.self, forKey: .resolution))
            .flatMap { $0.lenient(NativeAuthor.self, .approver) }
    }
}

public struct NativeQueueItem: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var text: String
    public var createdAt: Date?

    enum CodingKeys: String, CodingKey { case id, text, createdAt }

    public init(id: String, text: String, createdAt: Date? = nil) { self.id = id; self.text = text; self.createdAt = createdAt }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = c.lenient(String.self, .text) ?? ""
        createdAt = c.lenient(String.self, .createdAt).flatMap(DaemonDate.parse)
    }
}

/// Where a new workspace starts (`from` on `POST /native/projects/<id>/workspaces`).
public enum NativeWorkspaceSource: Sendable, Equatable {
    /// That branch itself, checked out.
    case branch(String)
    /// A new branch cut from that one, which becomes the target.
    case base(String)
    case pullRequest(Int)
    case issue(Int)

    var json: NativeJSON {
        switch self {
        case .branch(let b): .object(["kind": .string("branch"), "branch": .string(b)])
        case .base(let b): .object(["kind": .string("base"), "branch": .string(b)])
        case .pullRequest(let n): .object(["kind": .string("pr"), "number": .number(Double(n))])
        case .issue(let n): .object(["kind": .string("issue"), "number": .number(Double(n))])
        }
    }

    /// What the person typed: "#12", "12", a GitHub PR or issue URL, or a branch name.
    public static func parse(_ input: String, as kind: String) -> NativeWorkspaceSource? {
        let t = input.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return nil }
        func number() -> Int? {
            let last = t.split(separator: "/").last.map(String.init) ?? t
            return Int(last.hasPrefix("#") ? String(last.dropFirst()) : last).flatMap { $0 > 0 ? $0 : nil }
        }
        switch kind {
        case "pr": return number().map { .pullRequest($0) }
        case "issue": return number().map { .issue($0) }
        case "base": return t.contains(" ") ? nil : .base(t)
        default: return t.contains(" ") ? nil : .branch(t)
        }
    }
}

/// One row of `GET /native/projects/<id>/branches`.
public struct NativeBranchChoice: Sendable, Equatable, Decodable, Identifiable {
    public var name: String
    public var remote: Bool
    public var current: Bool
    /// A worktree already has it out: it cannot be opened twice.
    public var checkedOut: Bool
    public var lastCommitAt: Date?
    public var id: String { name }

    public init(name: String, remote: Bool = false, current: Bool = false, checkedOut: Bool = false, lastCommitAt: Date? = nil) {
        self.name = name; self.remote = remote; self.current = current; self.checkedOut = checkedOut; self.lastCommitAt = lastCommitAt
    }

    private enum CodingKeys: String, CodingKey { case name, remote, current, checkedOut, lastCommitAt }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = c.lenient(String.self, .name) ?? ""
        remote = c.lenient(Bool.self, .remote) ?? false
        current = c.lenient(Bool.self, .current) ?? false
        checkedOut = c.lenient(Bool.self, .checkedOut) ?? false
        lastCommitAt = c.lenient(String.self, .lastCommitAt).flatMap(DaemonDate.parse)
    }
}

/// One pull request or issue of `/pulls` and `/issues`.
public struct NativePickItem: Sendable, Equatable, Decodable, Identifiable {
    public var number: Int
    public var title: String
    public var author: String
    public var updatedAt: Date?
    public var branch: String?
    public var fork: Bool
    public var url: String
    public var id: Int { number }

    public init(number: Int, title: String, author: String = "", updatedAt: Date? = nil, branch: String? = nil, fork: Bool = false, url: String = "") {
        self.number = number; self.title = title; self.author = author; self.updatedAt = updatedAt
        self.branch = branch; self.fork = fork; self.url = url
    }

    private enum CodingKeys: String, CodingKey { case number, title, author, updatedAt, branch, fork, url }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        number = c.lenient(Int.self, .number) ?? 0
        title = c.lenient(String.self, .title) ?? ""
        author = c.lenient(String.self, .author) ?? ""
        updatedAt = c.lenient(String.self, .updatedAt).flatMap(DaemonDate.parse)
        branch = c.lenient(String.self, .branch)
        fork = c.lenient(Bool.self, .fork) ?? false
        url = c.lenient(String.self, .url) ?? ""
    }
}

/// `{ items, available, reason? }`: GitHub being out of reach is `available: false` with a plain reason, not an error.
public struct NativePickList: Sendable, Equatable, Decodable {
    public var items: [NativePickItem]
    public var available: Bool
    public var reason: String?

    public init(items: [NativePickItem] = [], available: Bool = true, reason: String? = nil) {
        self.items = items; self.available = available; self.reason = reason
    }

    private enum CodingKeys: String, CodingKey { case items, available, reason }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        items = (try? c.decode([NativePickItem].self, forKey: .items)) ?? []
        available = c.lenient(Bool.self, .available) ?? true
        reason = c.lenient(String.self, .reason)
    }
}

public struct NativeBacklogItem: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var title: String
    public var prompt: String
}

/// A prompt that starts a chat on a schedule (host `planner.ts`).
public struct NativeRoutine: Sendable, Equatable, Decodable, Identifiable {
    public struct Schedule: Sendable, Equatable, Decodable {
        public var kind: String
        public var every: Int?
        public var at: String?
        public var day: Int?
    }
    public var id: String
    public var title: String
    public var prompt: String
    public var schedule: Schedule
    public var agent: String
    public var model: String
    public var enabled: Bool
    public var newWorkspace: Bool
    public var lastRunAt: String?
    public var lastError: String?
    public var nextRunAt: String?

    /// "Every 6 hours", "Daily at 09:00", "Mondays at 08:00".
    public var scheduleWords: String {
        switch schedule.kind {
        case "hourly": let n = schedule.every ?? 1; return n == 1 ? "Every hour" : "Every \(n) hours"
        case "weekly":
            let days = ["Sundays", "Mondays", "Tuesdays", "Wednesdays", "Thursdays", "Fridays", "Saturdays"]
            return "\(days[min(6, max(0, schedule.day ?? 0))]) at \(schedule.at ?? "?")"
        default: return "Daily at \(schedule.at ?? "?")"
        }
    }
}

public struct NativeRoutineDraft: Sendable, Equatable {
    public var prompt = ""
    /// hourly, daily or weekly.
    public var kind = "daily"
    public var every = 6
    public var at = "09:00"
    public var day = 1
    public var agent = "claude"
    public var model = ""
    public var newWorkspace = true

    public init() {}

    public var isValid: Bool {
        !prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !model.isEmpty
            && (kind == "hourly" ? (1...168).contains(every) : at.range(of: #"^([01]\d|2[0-3]):[0-5]\d$"#, options: .regularExpression) != nil)
    }

    var json: NativeJSON {
        let schedule: NativeJSON = switch kind {
        case "hourly": .object(["kind": .string("hourly"), "every": .number(Double(every))])
        case "weekly": .object(["kind": .string("weekly"), "day": .number(Double(day)), "at": .string(at)])
        default: .object(["kind": .string("daily"), "at": .string(at)])
        }
        return .object([
            "prompt": .string(prompt), "schedule": schedule, "agent": .string(agent), "model": .string(model),
            "newWorkspace": .bool(newWorkspace),
        ])
    }
}

public struct NativeCreatedWorkspace: Sendable, Equatable, Decodable {
    public var workspace: NativeWorkspace
    /// A suggested first message (an issue's).
    public var prompt: String?
    public var title: String?
}

public struct NativeProject: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var name: String
    public var rootPath: String
    public var defaultBranch: String
    /// Sidebar organisation, kept by the host: hidden from the Ponds list, free-form labels, an uploaded icon.
    public var hidden: Bool
    public var labels: [String]
    public var iconUrl: String?
    public var iconUpdatedAt: String?
    /// A named pond colour (`PondColours`), only when one was chosen.
    public var colour: String?
    /// `git` (streams, changes, pull requests) or `folder` (any folder: chats run in it, no version history yet).
    /// A host that sends none holds only repositories.
    public var kind: String
    /// A git pond's Main place: the branch its own folder is on (a detached head is its short sha). Nil for a plain
    /// folder, and from a host that does not say.
    public var mainBranch: String?

    /// A pond in a plain folder: no streams, no Changes, no pull requests, until version history is turned on.
    public var isPlainFolder: Bool { kind == "folder" }

    enum CodingKeys: String, CodingKey { case id, name, rootPath, defaultBranch, hidden, labels, iconUrl, iconUpdatedAt, colour, kind, mainBranch }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        rootPath = try c.decode(String.self, forKey: .rootPath)
        defaultBranch = try c.decode(String.self, forKey: .defaultBranch)
        hidden = c.lenient(Bool.self, .hidden) ?? false
        labels = c.lenient([String].self, .labels) ?? []
        iconUrl = c.lenient(String.self, .iconUrl)
        // The host sends the icon file's mtime as a number; a string is accepted too.
        iconUpdatedAt = c.lenient(String.self, .iconUpdatedAt) ?? c.lenient(Double.self, .iconUpdatedAt).map { String(Int64($0)) }
        colour = c.lenient(String.self, .colour)
        kind = c.lenient(String.self, .kind) == "folder" ? "folder" : "git"
        mainBranch = c.lenient(String.self, .mainBranch)
    }

    public init(
        id: String, name: String, rootPath: String, defaultBranch: String,
        hidden: Bool = false, labels: [String] = [], iconUrl: String? = nil, iconUpdatedAt: String? = nil, colour: String? = nil,
        kind: String = "git", mainBranch: String? = nil
    ) {
        self.kind = kind
        self.mainBranch = mainBranch
        self.id = id; self.name = name; self.rootPath = rootPath; self.defaultBranch = defaultBranch
        self.hidden = hidden; self.labels = labels; self.iconUrl = iconUrl; self.iconUpdatedAt = iconUpdatedAt
        self.colour = colour
    }
}

/// A name the host suggests for a new stream: the title as shown, its folder slug and its git branch.
public struct NativeStreamSuggestion: Sendable, Equatable, Decodable {
    public var title: String
    public var slug: String
    public var branch: String
    public init(title: String, slug: String, branch: String) { self.title = title; self.slug = slug; self.branch = branch }
}

public struct NativeWorkspace: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var projectId: String
    public var name: String
    public var path: String
    public var branch: String
    /// ready, setting_up, setup_failed or archived (a host that does not say is read as ready).
    public var state: String
    /// First of the block of ten ports reserved for the workspace's scripts.
    public var port: Int?
    /// When the workspace was made; orders a branch that has no threads yet.
    public var createdAt: Date?
    /// What the stream is called on screen ("Detached HEAD Duck"); nil from a host that has no titles.
    public var title: String?

    /// The title, else the folder's name made readable ("wood-duck" shows as "Wood Duck").
    public var displayTitle: String {
        StreamName.resolve(title: title, name: name, branch: branch, repo: nil)
    }

    enum CodingKeys: String, CodingKey { case id, projectId, name, path, branch, state, port, createdAt, title }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        projectId = c.lenient(String.self, .projectId) ?? ""
        name = c.lenient(String.self, .name) ?? ""
        path = c.lenient(String.self, .path) ?? ""
        branch = c.lenient(String.self, .branch) ?? ""
        state = c.lenient(String.self, .state) ?? "ready"
        port = c.lenient(Int.self, .port)
        createdAt = c.lenient(String.self, .createdAt).flatMap(DaemonDate.parse)
        title = c.lenient(String.self, .title)
    }

    public init(id: String, projectId: String, name: String, path: String, branch: String, state: String = "ready", port: Int? = nil, createdAt: Date? = nil, title: String? = nil) {
        self.id = id; self.projectId = projectId; self.name = name; self.path = path; self.branch = branch; self.state = state
        self.port = port; self.createdAt = createdAt; self.title = title
    }
}

/// What a new native chat needs (`POST /native/sessions`).
public struct NativeNewSession: Sendable, Equatable {
    public var agent: String
    public var model: String
    public var permissionMode: String
    public var effort: String?
    public var cwd: String?
    public var projectId: String?
    public var newWorkspace: Bool
    /// The exact name of the new branch (with `newWorkspace`); nil lets the host pick a pond name.
    public var branch: String?
    public var text: String?
    /// Claude only: which models code and run commands. Nil or empty sends nothing.
    public var split: WorkSplit?
    /// Run in the pond's own folder (Main): needs `projectId`, never with a stream.
    public var main: Bool
    /// An existing stream: the host runs the chat in that stream's folder and stores the stream on the chat.
    public var workspaceId: String?
    /// Ducks mode (`ducksOwnBranch`): where the duck works. Replaces `main`, `workspaceId` and `newWorkspace`; nil lets the daemon decide.
    public var place: DuckPlace?
    /// A Duck role by name (22.8); the daemon applies it. `modelPicked`: the model was chosen by hand after the role, so it stays.
    public var role: String?
    public var modelPicked: Bool

    public init(
        agent: String, model: String, permissionMode: String = "bypassPermissions", effort: String? = nil, cwd: String? = nil,
        projectId: String? = nil, newWorkspace: Bool = false, branch: String? = nil, text: String? = nil, split: WorkSplit? = nil,
        main: Bool = false, workspaceId: String? = nil, place: DuckPlace? = nil, role: String? = nil, modelPicked: Bool = false
    ) {
        self.role = role; self.modelPicked = modelPicked
        self.place = place
        self.main = main; self.workspaceId = workspaceId
        self.agent = agent; self.model = model; self.permissionMode = permissionMode; self.effort = effort
        self.cwd = cwd; self.projectId = projectId; self.newWorkspace = newWorkspace; self.branch = branch
        self.text = text; self.split = split
    }
}

/// Failures of a host call, split by whether anything could have reached the host.
public enum NativeHostError: Error, Equatable, Sendable {
    /// Nothing is listening on the host's port: the request was never written.
    case hostDown
    case tokenMissing
    case tokenRejected
    /// The host answered with an error; `message` is its own fixed sentence ("can't steer", "no such session").
    case http(Int, String?)
    /// Timed out or dropped after the request was written: it may have been processed.
    case uncertain(String)
    case badResponse

    /// The words to show, never a body or a token.
    public var reason: String {
        switch self {
        case .hostDown: ConnectionStatus.hostDownReason
        case .tokenMissing: "Squeak's access token was not found"
        case .tokenRejected: "Squeak rejected the access token"
        case .http(let code, let m): ChatErrorText.hostSentence(status: code, message: m)
        case .uncertain(let m): m
        case .badResponse: "Squeak's session host answered something unreadable"
        }
    }

    var adapterError: AdapterError {
        switch self {
        case .hostDown: .daemonDown
        case .tokenMissing: .tokenMissing
        case .tokenRejected: .tokenRejected
        case .http(let c, _): .http(c)
        case .uncertain: .timedOut
        case .badResponse: .badResponse("unreadable session host answer")
        }
    }
}

/// What a control press on a native chat did. Never retried.
public enum NativeActionResult: Sendable, Equatable {
    case done
    /// The host said no, in its own sentence (409 "can't steer", "already resolved"): nothing changed.
    case refused(reason: String)
    case failed(reason: String)
}

// MARK: Stream events

/// One event of a chat's `/stream`. Messages are persisted (`seq`); a delta is ephemeral text.
public enum NativeEvent: Sendable, Equatable {
    case message(NativeMessage)
    /// A partial stream chunk: Claude's `stream_event`, Codex's `item/agentMessage/delta`. Never stored.
    case delta(NativeJSON)
    case status(String)
    case request(NativeRequest)
    case requestResolved(String)
    case queueChanged
    /// A queued message or a steer in flight added, changed or gone (`pending` frames); `consumed` on a removal the agent took in.
    case pending(NativePendingChange)
    /// What the reader had is gone from the host (pruned, or the host's database was reset): refetch the transcript.
    case reset(lastSeq: Int, prunedThrough: Int)
    /// The stream reconnected (not the first connection): the host replays its status and every open request, so what
    /// the reader holds about requests is replaced, not merged.
    case connected
    /// A stored timeline event (`timeline` frame, with the host's `seq`): the one source an open chat's feed reduces.
    case timeline(TimelineEvent)
    /// The message being written (a `timeline` frame with no `seq`): live only.
    case replyDelta(ReplyDelta)
}

struct SSEFrame: Equatable {
    var event: String
    var data: String
    var id: String?
}

/// Server-Sent Events by the line: a blank line ends a frame, `:` lines are comments.
struct SSEParser {
    private var event = ""
    private var data: [String] = []
    private var id: String?

    mutating func feed(_ line: String) -> SSEFrame? {
        if line.isEmpty {
            defer { event = ""; data = []; id = nil }
            guard !data.isEmpty || !event.isEmpty else { return nil }
            return SSEFrame(event: event.isEmpty ? "message" : event, data: data.joined(separator: "\n"), id: id)
        }
        if line.hasPrefix(":") { return nil }
        let (field, value): (Substring, Substring)
        if let colon = line.firstIndex(of: ":") {
            field = line[..<colon]
            var rest = line[line.index(after: colon)...]
            if rest.hasPrefix(" ") { rest = rest.dropFirst() }
            value = rest
        } else {
            field = Substring(line); value = ""
        }
        switch field {
        case "event": event = String(value)
        case "data": data.append(String(value))
        case "id": id = String(value)
        default: break
        }
        return nil
    }
}

extension NativeEvent {
    static func from(_ frame: SSEFrame) -> NativeEvent? {
        let decoder = JSONDecoder()
        let bytes = Data(frame.data.utf8)
        switch frame.event {
        case "message": return (try? decoder.decode(NativeMessage.self, from: bytes)).map(NativeEvent.message)
        case "delta": return (try? decoder.decode(NativeJSON.self, from: bytes)).map(NativeEvent.delta)
        case "status": return (try? decoder.decode(NativeJSON.self, from: bytes))?["status"]?.string.map(NativeEvent.status)
        case "request": return (try? decoder.decode(NativeRequest.self, from: bytes)).map(NativeEvent.request)
        case "request-resolved": return (try? decoder.decode(NativeJSON.self, from: bytes))?["requestId"]?.string.map(NativeEvent.requestResolved)
        case "queue": return .queueChanged
        case "pending":
            guard let j = try? decoder.decode(NativeJSON.self, from: bytes), let op = j["op"]?.string else { return nil }
            func item() -> NativePendingItem? {
                guard let raw = j["item"], let data = try? JSONEncoder().encode(raw) else { return nil }
                return try? decoder.decode(NativePendingItem.self, from: data)
            }
            switch op {
            case "snapshot":
                let list = (j["items"]?.array ?? []).compactMap { raw -> NativePendingItem? in
                    guard let data = try? JSONEncoder().encode(raw) else { return nil }
                    return try? decoder.decode(NativePendingItem.self, from: data)
                }
                return .pending(.snapshot(list))
            case "add": return item().map { .pending(.add($0)) }
            case "update": return item().map { .pending(.update($0)) }
            case "remove":
                guard let id = j["id"]?.string else { return nil }
                return .pending(.remove(id: id, consumed: j["consumed"]?.bool ?? false, seq: j["seq"]?.int))
            default: return nil
            }
        case "reset":
            let j = try? decoder.decode(NativeJSON.self, from: bytes)
            return .reset(lastSeq: j?["lastSeq"]?.int ?? 0, prunedThrough: j?["prunedThrough"]?.int ?? 0)
        case "timeline":
            if let d = TimelineEvent.replyDelta(from: bytes) { return .replyDelta(d) }
            return (try? decoder.decode(TimelineEvent.self, from: bytes)).map(NativeEvent.timeline)
        default: return nil
        }
    }
}

// MARK: Client

/// The host's answer to a message: queued behind a running turn, and/or the chat it moved to.
public struct NativeSendReply: Equatable, Sendable {
    public var queued: Bool
    public var movedTo: String?
    public init(queued: Bool, movedTo: String? = nil) { self.queued = queued; self.movedTo = movedTo }
    public static func decode(_ data: Data) -> NativeSendReply {
        let j = try? JSONDecoder().decode(NativeJSON.self, from: data)
        let moved = j?["movedTo"]?.string
        return NativeSendReply(queued: j?["queued"]?.bool ?? false, movedTo: (moved?.isEmpty == false) ? moved : nil)
    }
}
