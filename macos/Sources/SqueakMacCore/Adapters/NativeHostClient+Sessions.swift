import Foundation

// The sessions family of the host client (list, create, send, read, control, archive, model). Routes: `NativeRoutes` sessions.
// Must not name a path: every call goes through a `NativeRoutes` entry.

extension NativeHostClient {
    private struct Sessions: Decodable { var sessions: [NativeSession] }
    private struct One: Decodable { var session: NativeSession }
    private struct Messages: Decodable { var messages: [NativeMessage] }
    private struct CommandRow: Decodable { var name: String; var detail: String?; var plugin: String? }
    private struct Commands: Decodable { var commands: [CommandRow] }

    public func sessions() async throws -> [NativeSession] {
        try await decode(Sessions.self, try await call(NativeRoutes.sessionList)).sessions
    }

    /// nil when the host does not know the chat (404).
    public func session(id: NativeSessionId) async throws -> NativeSession? {
        do { return try await decode(One.self, try await call(NativeRoutes.sessionOne, id)).session }
        catch NativeHostError.http(404, _) { return nil }
    }

    public func createSession(_ spec: NativeNewSession) async throws -> NativeSession {
        var body: [String: NativeJSON] = [
            "agent": .string(spec.agent), "model": .string(spec.model), "permissionMode": .string(spec.permissionMode),
        ]
        if let e = spec.effort { body["effort"] = .string(e) }
        if let c = spec.cwd { body["cwd"] = .string(c) }
        if let p = spec.projectId { body["projectId"] = .string(p) }
        if let place = spec.place {
            body["place"] = place.json
        } else {
            if spec.main { body["main"] = .bool(true) }
            if let w = spec.workspaceId, !spec.main { body["workspaceId"] = .string(w) }
        }
        if spec.place == nil, spec.newWorkspace {
            if let b = Self.typed(spec.branch) { body["newWorkspace"] = .object(["branch": .string(b)]) }
            else { body["newWorkspace"] = .bool(true) }
        }
        if let sp = spec.split, !sp.isEmpty { body["split"] = sp.nativeJSON }
        if let t = spec.text, !t.isEmpty { body["text"] = .string(t) }
        Self.addRole(&body, role: spec.role, modelPicked: spec.modelPicked)
        return try await decode(One.self, try await call(NativeRoutes.sessionCreate, body: .object(body), timeout: 30)).session
    }

    /// Sends a message; true when the host queued it behind a running turn. A refused connection (`hostDown`: nothing
    /// was written) is tried again twice, 300 ms and 1 s apart; anything else (a timeout, a dropped connection, any
    /// answer from the host) is final, so a message the host may have accepted is never sent twice.
    public func send(id: NativeSessionId, text: String, mode: SendMode, clientNonce: String? = nil) async throws -> Bool {
        try await sendReply(id: id, text: text, mode: mode, clientNonce: clientNonce).queued
    }

    /// `send`, with the whole reply: a chat that sat in a pond's Main moves to its own branch first, and the host
    /// answers `movedTo`, the new chat that got the message.
    public func sendReply(id: NativeSessionId, text: String, mode: SendMode, clientNonce: String? = nil, room: Bool = false) async throws -> NativeSendReply {
        var delays = sendRetryDelays[...]
        var body: [String: NativeJSON] = ["text": .string(text), "mode": .string(mode.rawValue)]
        // The host echoes this on the turn it starts, so this Mac's own row meets it without a second one.
        if let clientNonce { body["clientNonce"] = .string(clientNonce) }
        // An @duck send from a pond's room: the host marks its turn, the only kind the room shows.
        if room { body["room"] = .bool(true) }
        while true {
            do {
                let r = try await call(NativeRoutes.sessionSend, id, body: .object(body), timeout: 20, maybeSent: true)
                return NativeSendReply.decode(r)
            } catch NativeHostError.hostDown {
                guard let wait = delays.popFirst() else { throw NativeHostError.hostDown }
                if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
                if Task.isCancelled { throw NativeHostError.hostDown }
            }
        }
    }

    /// Asks the host to have the chat's agent ready before the first send. No route (404): ignored.
    public func warm(id: NativeSessionId) async {
        _ = try? await call(NativeRoutes.sessionWarm, id, body: .object([:]))
    }

    /// The chat's timeline log: `since` a seq (a reconnect, a gap), or whole turns (the newest `turns`, or the `turns`
    /// before `before`). No route (404).
    public func timeline(id: NativeSessionId, since: Int? = nil, turns: Int? = nil, before: Int? = nil, limit: Int? = nil) async throws -> TimelinePage {
        var q: [String] = []
        if let since { q.append("since=\(since)") }
        if let turns { q.append("turns=\(turns)") }
        if let before { q.append("before=\(before)") }
        if let limit { q.append("limit=\(limit)") }
        return try await decode(TimelinePage.self, try await call(NativeRoutes.sessionTimeline, id, query: q.isEmpty ? "" : "?" + q.joined(separator: "&")))
    }

    /// `limit` rows after `after`, oldest first.
    public func messages(id: NativeSessionId, after: Int = 0, limit: Int = 500, skipping kinds: [String] = []) async throws -> [NativeMessage] {
        // The host leaves these kinds out (a host that does not know the word sends them, which is harmless).
        let skip = kinds.isEmpty ? "" : "&skip=" + kinds.joined(separator: ",")
        return try await decode(Messages.self, try await call(NativeRoutes.sessionMessages, id, query: "?after=\(after)&limit=\(limit)\(skip)")).messages
    }

    /// The newest `limit` rows before `before` (nil: before everything), still oldest first.
    public func messages(id: NativeSessionId, before: Int?, limit: Int) async throws -> [NativeMessage] {
        let b = before.map(String.init) ?? "latest"
        return try await decode(Messages.self, try await call(NativeRoutes.sessionMessages, id, query: "?before=\(b)&limit=\(limit)")).messages
    }

    /// The `/` list for one chat, in the daemon's order: Squeak's built-ins first, then (Claude chats) the skills and
    /// commands on disk and every enabled plugin's. Codex chats get the built-ins only.
    public func commands(sessionId: NativeSessionId) async throws -> [SlashCommand] {
        let rows = try await decode(Commands.self, try await call(NativeRoutes.sessionCommands, sessionId)).commands
        return SlashCommands.normalized(rows.map { SlashCommand(name: $0.name, detail: $0.detail ?? "", plugin: $0.plugin ?? "") })
    }

    /// The `/` list for a chat in `cwd`: the user's and the project's skills and commands and every enabled plugin's
    /// (`plugin:skill`), found by the host the way Claude Code finds them.
    public func commands(cwd: String?) async throws -> [SlashCommand] {
        let q = cwd.flatMap { $0.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) }.map { "?cwd=\($0)" } ?? ""
        let rows = try await decode(Commands.self, try await call(NativeRoutes.folderCommands, query: q)).commands
        return SlashCommands.normalized(rows.map { SlashCommand(name: $0.name, detail: $0.detail ?? "", plugin: $0.plugin ?? "") })
    }

    /// Tells the host which chat is in front (`nil`: none). It silences that chat's needs-you notices and forgets the word
    /// after a minute, so the caller repeats it while the chat stays in front. Best effort: no route answers 404.
    public func setFocus(sessionId: String?) async {
        let body: NativeJSON = .object(["sessionId": sessionId.map { .string($0) } ?? .null])
        _ = try? await call(NativeRoutes.focus, body: body, timeout: 4)
    }

    /// "Keep waiting" on a stalled chat (01.10b): the host restarts its stall clock. 404 for an unknown chat.
    public func keepWaiting(id: NativeSessionId) async throws {
        _ = try await call(NativeRoutes.sessionKeepWaiting, id, body: .object([:]))
    }

    public func interrupt(id: NativeSessionId) async throws {
        _ = try await call(NativeRoutes.sessionInterrupt, id, body: .object([:]))
    }

    /// Has the agent compact its context (Claude: `/compact`, Codex: its own thread compaction). 409 while it works.
    public func compact(id: NativeSessionId) async throws {
        _ = try await call(NativeRoutes.sessionCompact, id, body: .object([:]))
    }

    /// "Try again" after a failed turn: the host sends the last message once more, unless the agent already got somewhere
    /// with it (then `resent` is false and `reason` says so).
    public func retry(id: NativeSessionId) async throws -> (resent: Bool, reason: String?) {
        let j = try await decode(NativeJSON.self, try await call(NativeRoutes.sessionRetry, id, body: .object([:]), timeout: 30))
        return (j["resent"]?.bool ?? false, j["reason"]?.string)
    }

    /// The person opened this failed chat or dismissed it: it stops counting under Needs you. `false` when it was not failed
    /// (another surface got there first), which is not an error.
    @discardableResult
    public func dismissError(id: NativeSessionId) async throws -> Bool {
        let j = try await decode(NativeJSON.self, try await call(NativeRoutes.sessionDismissError, id, body: .object([:]), timeout: 10))
        return j["dismissed"]?.bool ?? false
    }

    /// The opening message for a new thread that continues this chat: a cheap model's summary, which the person edits.
    public func handoffDraft(id: NativeSessionId) async throws -> String {
        let j = try await decode(NativeJSON.self, try await call(NativeRoutes.sessionHandoffDraft, id, body: .object([:]), timeout: 60))
        return j["summary"]?.string ?? ""
    }

    /// Creates the linked thread (same workspace and model) and sends `summary` as its first message.
    public func handoff(id: NativeSessionId, summary: String) async throws -> NativeSession {
        struct Out: Decodable { var session: NativeSession }
        return try await decode(Out.self, try await call(NativeRoutes.sessionHandoff, id, body: .object(["summary": .string(summary)]), timeout: 30)).session
    }

    public func setMode(id: NativeSessionId, permissionMode: String) async throws {
        _ = try await call(NativeRoutes.sessionMode, id, body: .object(["permissionMode": .string(permissionMode)]))
    }

    /// The person's own name for the chat; the host stores it and it wins over any earlier title.
    public func renameSession(id: NativeSessionId, title: String) async throws {
        _ = try await call(NativeRoutes.sessionTitle, id, body: .object(["title": .string(title)]))
    }

    /// Archives the chat or brings it back. A waiting chat is archived at once; a working one is refused (the host's own
    /// sentence) unless `stop`, which stops the turn and drops the queue first. The host's doing, so every client agrees.
    public func archiveSession(id: NativeSessionId, archived: Bool, stop: Bool = false) async throws {
        let body: [String: NativeJSON] = archived && stop ? ["stop": .bool(true)] : [:]
        _ = try await call(archived ? NativeRoutes.sessionArchive : NativeRoutes.sessionUnarchive, id, body: .object(body), timeout: stop ? 30 : 8)
    }

    /// Claude switches on its live process; Codex carries it on its next turn. `effort` nil keeps the chat's.
    public func setModel(id: NativeSessionId, model: String, effort: String? = nil, split: WorkSplit? = nil) async throws {
        var body: [String: NativeJSON] = ["model": .string(model)]
        if let effort { body["effort"] = .string(effort) }
        // A preset picked here: its split goes in front of the NEXT message (an empty one clears a pending split).
        if let split { body["split"] = split.nativeJSON }
        _ = try await call(NativeRoutes.sessionModel, id, body: .object(body))
    }
}
