import Foundation

/// Talks to the running Squeak daemon. Transport and token are injected so
/// tests never touch the network or the real token file.
public struct DaemonClient: Sendable {
    public static let defaultPort = 8477

    public let baseURL: URL
    private let transport: any HTTPTransport
    package let tokenProvider: @Sendable () -> String?
    /// Told when a reply's result shows Squeak Hands lacked a grant (the menu-bar tips listen); never changes the result.
    public var onReplySignal: (@Sendable (ReplyGrantSignal) -> Void)?
    /// `/state` as the last read left it: its ETag (the daemon answers 304 while nothing changed), the decoded value,
    /// and a window in which every reader shares one read.
    let stateCache: DaemonStateCache

    /// `stateShareWindow`: readers within this long of the last answer reuse it (the broker's two adapters, the usage
    /// and awake reads all ask for `/state`). Zero (the default, for tests) shares only reads in flight.
    public init(baseURL: URL, transport: any HTTPTransport = URLSessionTransport(), tokenProvider: @escaping @Sendable () -> String?,
                onReplySignal: (@Sendable (ReplyGrantSignal) -> Void)? = nil,
                stateShareWindow: TimeInterval = 0, now: @escaping @Sendable () -> Date = { Date() }) {
        self.stateCache = DaemonStateCache(window: stateShareWindow, now: now)
        self.baseURL = baseURL
        self.transport = transport
        self.tokenProvider = tokenProvider
        self.onReplySignal = onReplySignal
    }

    /// Port from `SQUEAK_DAEMON_PORT`, else 8477; token from the daemon's token file.
    public static func live(
        environment: [String: String] = ProcessInfo.processInfo.environment,
        tokenFile: URL = DaemonClient.defaultTokenFile,
        transport: any HTTPTransport = URLSessionTransport(),
        stateShareWindow: TimeInterval = 0.75
    ) -> DaemonClient {
        let port = environment["SQUEAK_DAEMON_PORT"].flatMap { Int($0) } ?? defaultPort
        return DaemonClient(
            baseURL: URL(string: "http://127.0.0.1:\(port)")!,
            transport: transport,
            tokenProvider: { Self.readToken(at: tokenFile) },
            stateShareWindow: stateShareWindow
        )
    }

    public static var defaultTokenFile: URL {
        URL.homeDirectory.appending(path: "Library/Application Support/squeak/hook-token")
    }

    public static func readToken(at url: URL) -> String? {
        guard let s = try? String(contentsOf: url, encoding: .utf8) else { return nil }
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    public var hasToken: Bool { tokenProvider() != nil }

    // MARK: Routes

    public func state() async throws -> DaemonState {
        try await stateCache.read { etag in
            var headers: [String: String] = [:]
            if let etag { headers["if-none-match"] = etag }
            return try await self.get("/state", token: false, extraHeaders: headers)
        } decode: { body in
            // A daemon still starting answers an empty `starting: true` state; that is not "no sessions", so it reads as
            // a short outage (debounced) and the last good list stays on screen.
            if (try? JSONDecoder().decode(Starting.self, from: body))?.starting == true { throw AdapterError.daemonDown }
            return try self.decode(DaemonState.self, body)
        }
    }
    private struct Starting: Decodable { var starting: Bool? }

    /// nil when the daemon predates the transcript route (404).
    public func transcript(replyTarget: String, limit: Int, before: String? = nil) async throws -> DaemonTranscript? {
        // `before` is digits and nothing else; anything else is not sent.
        var query = "limit=\(limit)"
        if let before, !before.isEmpty, before.allSatisfy(\.isASCII), before.allSatisfy(\.isNumber) { query += "&before=\(before)" }
        let r = try await get("/control/session/\(Self.encode(replyTarget))/transcript?\(query)", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(DaemonTranscript.self, r.body)
    }

    public func lastMessage(replyTarget: String) async throws -> DaemonLastMessage? {
        let r = try await get("/control/session/\(Self.encode(replyTarget))/message", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(DaemonLastMessage.self, r.body)
    }

    public func activity(sessionKey: String) async throws -> DaemonActivity {
        let r = try await get("/control/session/\(Self.encode(sessionKey))/activity", token: true)
        try Self.check(r.status)
        return try decode(DaemonActivity.self, r.body)
    }

    /// One subagent's steps. nil when the daemon does not know the task or predates the route (404); a task id that
    /// is not a plain id is never sent.
    public func subagentActivity(sessionKey: String, taskId: String) async throws -> DaemonSubagentFeed? {
        guard SubagentFeedPresentation.isValidTaskId(taskId) else { return nil }
        let r = try await get("/control/session/\(Self.encode(sessionKey))/subagent/\(Self.encode(taskId))/activity", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(DaemonSubagentFeed.self, r.body)
    }

    // MARK: Queue (Conductor chats; nil / a clear result means the daemon predates the routes)

    /// The messages waiting for the turn to end, oldest first. nil when they cannot be read: a daemon without the route
    /// (404/503), a chat that is not Conductor's, or Conductor's relay being down.
    public func queue(sessionId: String) async throws -> [QueuedMessage]? {
        let r = try await get("/control/session/\(Self.encode(sessionId))/queue", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(DaemonQueueBody.self, r.body).items.sorted { $0.position < $1.position }
    }

    /// Steers a queued message into the running turn now. One attempt, never retried.
    public func promoteQueued(sessionId: String, messageId: String) async -> QueueChangeResult {
        await changeQueued(sessionId: sessionId, messageId: messageId, verb: "promote")
    }

    /// Deletes a queued message. One attempt, never retried.
    public func cancelQueued(sessionId: String, messageId: String) async -> QueueChangeResult {
        await changeQueued(sessionId: sessionId, messageId: messageId, verb: "cancel")
    }

    /// Hides a thread in Squeak only (or shows it again): `POST /control/session/<key>/archive`. Never retried; a refusal
    /// carries the daemon's own sentence. Squeak chats are archived through the session host instead.
    public func archiveThread(sessionKey: String, archived: Bool) async -> NativeActionResult {
        do {
            let body = try JSONSerialization.data(withJSONObject: ["archived": archived])
            let r = try await post("/control/session/\(Self.encode(sessionKey))/archive", body: body, timeout: 20)
            if r.status == 401 || r.status == 403 { return .failed(reason: "Squeak rejected the access token") }
            let reply = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            if reply?["ok"] as? Bool == true { return .done }
            if r.status == 404 || r.status == 503 { return .failed(reason: "Update the Squeak service on this Mac to archive this duck.") }
            return .refused(reason: (reply?["error"] as? String) ?? "Squeak couldn't archive that duck.")
        } catch AdapterError.tokenMissing {
            return .failed(reason: "Squeak's access token was not found")
        } catch {
            return .failed(reason: "Squeak isn't running.")
        }
    }

    private func changeQueued(sessionId: String, messageId: String, verb: String) async -> QueueChangeResult {
        // A message id is a plain token; anything else is never sent.
        guard !messageId.isEmpty, messageId.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "_" || $0 == "-") }) else {
            return .failed(reason: "That queued message can't be changed.")
        }
        do {
            let r = try await post("/control/session/\(Self.encode(sessionId))/queue/\(messageId)/\(verb)", timeout: 20)
            if r.status == 401 || r.status == 403 { return .failed(reason: "Squeak rejected the access token") }
            let reply = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            if reply?["ok"] as? Bool == true { return .done }
            if r.status == 404, reply != nil { return .alreadySent }
            if r.status == 404 || r.status == 503 { return .failed(reason: "Update the Squeak service on this Mac to do that from here.") }
            return .failed(reason: (reply?["reason"] as? String) ?? "Squeak couldn't change that message.")
        } catch AdapterError.tokenMissing {
            return .failed(reason: "Squeak's access token was not found")
        } catch {
            return .failed(reason: "Squeak isn't running.")
        }
    }

    /// Maps every outcome to a `SendResult`; this never throws and never retries.
    /// `answersTurn` names the turn this answers; the daemon refuses it once the chat has moved on.
    public func reply(replyTarget: String, text: String, mode: SendMode = .queue, answersTurn: String? = nil) async -> SendResult {
        guard let token = tokenProvider() else { return .notSent(reason: "Squeak's access token was not found") }
        // Always names its mode: the daemon's shared default (`/control/send-default`) must never decide a send.
        var fields = ["text": text, "mode": mode.rawValue]
        if let answersTurn, !answersTurn.isEmpty { fields["answersTurn"] = answersTurn }
        guard let body = try? JSONEncoder().encode(fields) else { return .notSent(reason: "Could not encode the message") }
        let request = HTTPRequest(
            method: "POST",
            url: url("/control/session/\(Self.encode(replyTarget))/reply"),
            headers: ["x-squeak-token": token, "content-type": "application/json"],
            body: body,
            timeout: 20
        )
        let response: HTTPResponse
        do {
            response = try await transport.send(request)
        } catch let e as TransportError {
            switch e {
            case .connectionRefused: return .notSent(reason: "Squeak is not running")
            case .timedOut: return .uncertain(reason: "Timed out waiting for Squeak. Check Conductor before sending again.")
            case .connectionLost: return .uncertain(reason: "Connection to Squeak dropped. Check Conductor before sending again.")
            case .other(let m): return .notSent(reason: m)
            }
        } catch {
            return .notSent(reason: "Request failed")
        }
        if response.status == 401 || response.status == 403 { return .notSent(reason: "Squeak rejected the access token") }
        let parsed = try? JSONDecoder().decode(DaemonReplyBody.self, from: response.body)
        if let signal = ReplyGrantSignal.read(
            via: parsed?.via, fallbackReason: parsed?.fallbackReason, refusedReason: parsed?.status == "refused" ? parsed?.reason : nil) {
            onReplySignal?(signal)
        }
        switch parsed?.status {
        case "started":
            return .accepted(via: parsed?.via ?? "conductor", delivery: parsed?.delivery.flatMap(Delivery.init(rawValue:)), note: parsed?.note)
        case "refused":
            return .refused(reason: parsed?.reason ?? "Squeak refused the message")
        default:
            if (400..<500).contains(response.status) { return .refused(reason: "Squeak rejected the request (HTTP \(response.status))") }
            return .uncertain(reason: "Unexpected reply from Squeak (HTTP \(response.status)). Check Conductor before sending again.")
        }
    }

    // MARK: Send default (nil: the daemon predates the route, 404/503)

    /// What a message to a working chat does when it names no mode.
    public func sendDefault() async throws -> SendMode? {
        let r = try await get("/control/send-default", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(DaemonSendDefaultBody.self, r.body).mode
    }

    /// Saves the choice; the daemon answers with what it saved. nil when the daemon cannot (404/503/400).
    public func setSendDefault(_ mode: SendMode) async throws -> SendMode? {
        let body = Data(#"{"mode":"\#(mode.rawValue)"}"#.utf8)
        let r = try await post("/control/send-default", body: body)
        if r.status == 404 || r.status == 503 || r.status == 400 { return nil }
        try Self.check(r.status)
        return try decode(DaemonSendDefaultBody.self, r.body).mode
    }

    // MARK: Usage

    /// Takes one fresh Claude limits reading. The daemon fetches usage from Claude without consuming tokens, so it
    /// is only ever called from the user's own press of Refresh. Nil when the daemon predates the route.
    public func refreshClaudeUsage() async throws -> ClaudeRefreshResult? {
        let r = try await post("/control/usage/claude-refresh", timeout: 100)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        let body = try decode(DaemonClaudeRefreshBody.self, r.body)
        return ClaudeRefreshResult(
            claude: body.claudeLimits?.usage, throttled: body.throttled ?? false, refreshed: body.refreshed ?? false, error: body.error)
    }

    // MARK: Claude accounts (nil: the daemon predates the route or cannot switch: 404/503)

    public func claudeAccounts() async throws -> ClaudeAccountList? {
        let r = try await get("/control/claude-accounts", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(ClaudeAccountList.self, r.body)
    }

    /// Switches to a saved account (`POST /control/claude-accounts` `{ "use": name }`). A 400 carries the daemon's
    /// fixed sentence.
    public func useClaudeAccount(_ name: String) async throws -> ClaudeAccountOutcome {
        struct Body: Encodable { var use: String }
        struct Answer: Decodable { var current: String? }
        struct Refusal: Decodable { var error: String? }
        let r = try await post("/control/claude-accounts", body: try JSONEncoder().encode(Body(use: name)), timeout: 30)
        if r.status == 404 || r.status == 503 { return .outdated }
        if r.status == 400 {
            return .refused((try? JSONDecoder().decode(Refusal.self, from: r.body))?.error ?? "Squeak couldn't switch the account.")
        }
        try Self.check(r.status)
        return .switched(current: (try? JSONDecoder().decode(Answer.self, from: r.body))?.current)
    }

    // MARK: Channels (nil means the daemon predates the route: 404)

    public func channels() async throws -> ChannelsStatus? {
        let r = try await get("/control/channels", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(ChannelsStatus.self, r.body)
    }

    // MARK: Zoho Cliq handlers (nil means the daemon predates the route: 404)

    public func cliqHandlers() async throws -> CliqHandlersView? {
        let r = try await get("/control/cliq/handlers", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqHandlersView.self, r.body)
    }

    public func cliqRegenerate() async throws -> CliqRegenerateResult? {
        let r = try await post("/control/cliq/handlers/regenerate")
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqRegenerateResult.self, r.body)
    }

    /// Hosted Macs: try registering the Cliq key with Squeak's cloud again now.
    public func cliqRetry() async throws -> CliqHandlersView? {
        let r = try await post("/control/cliq/handlers/retry")
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqHandlersView.self, r.body)
    }

    // MARK: Room in Cliq (nil means the daemon predates the routes: 404 or 503)

    public func cliqMirror() async throws -> CliqMirrorView? {
        let r = try await get("/control/cliq/mirror", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqMirrorView.self, r.body)
    }

    /// Sends a ping through the bot's handler; Cliq can take several seconds to answer.
    public func cliqMirrorCheck() async throws -> CliqMirrorView.Check? {
        let r = try await post("/control/cliq/mirror/check", timeout: 40)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqMirrorView.Check.self, r.body)
    }

    public func cliqMirrorBind(pondId: String) async throws -> CliqMirrorOutcome? {
        try await cliqMirrorChange("bind", pondId: pondId)
    }

    public func cliqMirrorUnbind(pondId: String) async throws -> CliqMirrorOutcome? {
        try await cliqMirrorChange("unbind", pondId: pondId)
    }

    private func cliqMirrorChange(_ action: String, pondId: String) async throws -> CliqMirrorOutcome? {
        struct Body: Encodable { var pondId: String }
        let r = try await post("/control/cliq/mirror/\(action)", body: try JSONEncoder().encode(Body(pondId: pondId)), timeout: 40)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqMirrorOutcome.self, r.body)
    }

    // MARK: Zoho Cliq setup wizard (nil means the daemon predates the routes: 404 or 503)

    public func cliqWizard() async throws -> CliqWizardView? {
        try wizardView(try await get("/control/cliq/wizard", token: true))
    }
    public func cliqWizardHost(_ host: String) async throws -> CliqWizardView? {
        struct Body: Encodable { var cliqHost: String }
        return try await wizardPost("host", Body(cliqHost: host))
    }
    public func cliqWizardBot(uniqueName: String) async throws -> CliqWizardView? {
        struct Body: Encodable { var uniqueName: String }
        return try await wizardPost("bot", Body(uniqueName: uniqueName))
    }
    /// The webhook token is a secret: it goes in the body only and is never logged.
    public func cliqWizardToken(_ token: String) async throws -> CliqWizardView? {
        struct Body: Encodable { var token: String }
        return try await wizardPost("token", Body(token: token))
    }
    public func cliqWizardOwner(confirm: Bool) async throws -> CliqWizardView? {
        struct Body: Encodable { var confirm: Bool }
        return try await wizardPost("owner", Body(confirm: confirm))
    }
    /// Welcome's Start.
    public func cliqWizardStart() async throws -> CliqWizardView? {
        try wizardView(try await post("/control/cliq/wizard/start", timeout: 40))
    }
    /// The two settings on the bot are ticked in Cliq.
    public func cliqWizardBotSettings(done: Bool) async throws -> CliqWizardView? {
        struct Body: Encodable { var done: Bool }
        return try await wizardPost("bot-settings", Body(done: done))
    }
    /// Go on before the connection can be checked; the code step verifies it.
    public func cliqWizardConnectionLater() async throws -> CliqWizardView? {
        struct Body: Encodable { var later: Bool }
        return try await wizardPost("connection", Body(later: true))
    }
    public func cliqWizardDisconnect() async throws -> CliqWizardView? {
        try wizardView(try await post("/control/cliq/wizard/disconnect", timeout: 40))
    }
    public func cliqWizardCheck() async throws -> CliqWizardView? {
        try wizardView(try await post("/control/cliq/wizard/check", timeout: 40))
    }

    // MARK: One Pond's Cliq popout (nil means the daemon predates the routes: 404 or 503)

    public func cliqPond(pondId: String) async throws -> CliqPondView? {
        let q = pondId.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? ""
        return try pondView(try await get("/control/cliq/pond?pondId=\(q)", token: true))
    }
    public func cliqPondLink(pondId: String) async throws -> CliqPondView? {
        struct Body: Encodable { var pondId: String }
        return try await pondPost("link", Body(pondId: pondId))
    }
    public func cliqPondPause(pondId: String, paused: Bool) async throws -> CliqPondView? {
        struct Body: Encodable { var pondId: String; var paused: Bool }
        return try await pondPost("pause", Body(pondId: pondId, paused: paused))
    }
    public func cliqPondUnlink(pondId: String) async throws -> CliqPondView? {
        struct Body: Encodable { var pondId: String }
        return try await pondPost("unlink", Body(pondId: pondId))
    }

    public func cliqPondRepair(pondId: String) async throws -> CliqPondView? {
        struct Body: Encodable { var pondId: String }
        return try await pondPost("repair", Body(pondId: pondId))
    }

    private func pondPost<B: Encodable>(_ action: String, _ body: B) async throws -> CliqPondView? {
        try pondView(try await post("/control/cliq/pond/\(action)", body: try JSONEncoder().encode(body), timeout: 40))
    }

    private func pondView(_ r: HTTPResponse) throws -> CliqPondView? {
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqPondView.self, r.body)
    }

    private func wizardPost<B: Encodable>(_ action: String, _ body: B) async throws -> CliqWizardView? {
        try wizardView(try await post("/control/cliq/wizard/\(action)", body: try JSONEncoder().encode(body), timeout: 40))
    }

    private func wizardView(_ r: HTTPResponse) throws -> CliqWizardView? {
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqWizardView.self, r.body)
    }

    // MARK: Linked accounts: Cliq users linked to this account (nil means the daemon predates the routes)

    public func cliqLinkedAccounts() async throws -> CliqLinkedAccounts? {
        let r = try await get("/control/cliq/links", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqLinkedAccounts.self, r.body)
    }

    public func cliqUnlink(id: String) async throws -> CliqMirrorOutcome? {
        struct Body: Encodable { var id: String }
        let r = try await post("/control/cliq/links/unlink", body: try JSONEncoder().encode(Body(id: id)), timeout: 20)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CliqMirrorOutcome.self, r.body)
    }

    // MARK: Notification settings (nil means the daemon predates the route: 404)

    public func notifySettings() async throws -> NotifySettings? {
        let r = try await get("/control/notify", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(NotifySettings.self, r.body)
    }

    /// One change, one key. `.saved` carries the settings after it when the answer is readable.
    public func changeNotify(_ channel: NotifyChannel, _ change: NotifyChange) async throws -> NotifyOutcome {
        let r = try await post("/control/notify", body: change.requestBody(channel: channel))
        if r.status == 404 { return .outdated }
        try Self.check(r.status)
        return .saved(try? JSONDecoder().decode(NotifySettings.self, from: r.body))
    }

    // MARK: New chat presets (nil: the daemon predates the route or has none: 404/503)

    public func chatPresets() async throws -> DaemonChatPresets? {
        let r = try await get("/control/presets", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(DaemonChatPresets.self, r.body)
    }

    /// One change, already a request body (`ChatPresetRequest`). A 400 is the daemon refusing it: `.refused`.
    public func changeChatPreset(_ body: Data) async throws -> ChatPresetOutcome {
        let r = try await post("/control/presets", body: body)
        if r.status == 404 || r.status == 503 { return .outdated }
        if r.status == 400 { return .refused }
        try Self.check(r.status)
        return .saved(try? JSONDecoder().decode(DaemonChatPresets.self, from: r.body))
    }

    // MARK: Voice (nil means the daemon predates the route: 404)

    public func voiceSettings() async throws -> VoiceSettings? {
        let r = try await get("/control/voice", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(VoiceSettings.self, r.body)
    }

    /// Sets the extension to ring, or clears it with nil. The daemon refuses anything but 2 to 6 digits.
    public func setVoiceCallee(_ callee: String?) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: VoiceSettings.requestBody(callee: callee))
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Sets how the call's assistant speaks. nil = a daemon without it (404); a 400 is the daemon's own sentence.
    public func setVoicePersona(_ persona: VoicePersona) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: persona.requestBody())
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Sets when a call rings. nil = a daemon without it (404); a 400 is the daemon's own sentence.
    public func setVoiceHold(_ hold: CallHold) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: hold.requestBody())
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Sets the model preset chats started from a call use (nil = the workspace's usual). nil answer = a daemon without it (404).
    public func setVoiceNewChatModel(_ pick: CallNewChatModel?) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: CallNewChatModel.requestBody(pick))
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Saves "Offer the chat that's waiting on you first". nil = a daemon without it (404).
    public func setVoiceOfferWaitingChat(_ on: Bool) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: VoiceSettings.offerWaitingChatBody(on))
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Turns the Mac's realistic call voice on or off, or picks its voice. nil = a daemon without the route (404).
    public func setNaturalVoice(enabled: Bool? = nil, voice: String? = nil, engine: String? = nil,
                                emotion: NaturalEmotion? = nil, speed: Double? = nil) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: NaturalVoice.requestBody(enabled: enabled, voice: voice, engine: engine, emotion: emotion, speed: speed))
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// A fixed WAV sample made locally using the call voice. Never places a call or changes its settings.
    public func previewNaturalVoice(_ voice: String, engine: String? = nil) async throws -> Data {
        var object = ["voice": voice]
        if let engine { object["engine"] = engine }
        let body = try JSONSerialization.data(withJSONObject: object)
        let r = try await post("/control/voice/preview", body: body, timeout: 65)
        try Self.check(r.status)
        return r.body
    }

    /// How the realistic voice install is doing. nil = a daemon without the route (404 or 503).
    public func naturalSetupStatus() async throws -> NaturalSetupStatus? {
        let r = try await get("/control/voice/natural/setup", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(NaturalSetupStatus.self, r.body)
    }

    /// Starts the install in the daemon (or joins the one that runs). Never downloads anything in this process.
    public func startNaturalSetup(engine: String? = nil) async throws -> NaturalSetupOutcome {
        let r = try await post("/control/voice/natural/setup", body: NaturalSetup.requestBody(engine: engine), timeout: 15)
        if r.status == 404 || r.status == 503 { return .outdated }
        if r.status == 400 { return .refused(PinOutcome.reason(from: r.body)) }
        try Self.check(r.status)
        return .started(try decode(NaturalSetupStatus.self, r.body))
    }

    /// Deletes an installed engine's folder. Refusals (the current engine, the only one) carry the daemon's sentence.
    public func removeNaturalEngine(_ engine: String) async throws -> NaturalRemoveOutcome {
        let r = try await post("/control/voice/natural/remove", body: NaturalSetup.removeBody(engine: engine), timeout: 30)
        if r.status == 404 || r.status == 503 { return .outdated }
        if r.status == 400 { return .refused(PinOutcome.reason(from: r.body)) }
        try Self.check(r.status)
        return .removed
    }

    /// Places a test call. `.done` carries the view with `lastTest` ringing; `.refused` the daemon's sentence.
    public func testVoiceCall() async throws -> PinOutcome {
        let r = try await post("/control/voice", body: VoiceSettings.testRequestBody())
        if r.status == 404 { return .outdated }
        if r.status == 400 { return .refused(PinOutcome.reason(from: r.body)) }
        try Self.check(r.status)
        return .done(try? JSONDecoder().decode(VoiceSettings.self, from: r.body))
    }

    /// Pauses or resumes calls. nil = a daemon without the route (404).
    public func setVoicePause(_ choice: VoicePauseChoice) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: choice.requestBody())
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Turns Phone calls on or off (the setup is kept). nil = a daemon without the switch (a 400 from one that does not know it).
    public func setVoiceEnabled(_ on: Bool) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: VoiceSettings.enabledRequestBody(on))
        if r.status == 404 || r.status == 400 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Replaces the quick-workspace list. nil = a daemon without the route (404).
    public func setVoiceFavorites(_ list: [FavoriteWorkspace]) async throws -> VoiceSettings? {
        let r = try await post("/control/voice", body: QuickWorkspaces.requestBody(list))
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try? JSONDecoder().decode(VoiceSettings.self, from: r.body)
    }

    /// Types the add-on's code. `.unavailable` = a daemon without the claim route (404).
    public func claimGateway(code: String) async throws -> GatewayClaimOutcome {
        let r = try await post("/control/voice/gateway/claim", body: GatewayClaim.requestBody(code: code), timeout: 20)
        return GatewayClaim.outcome(status: r.status, body: r.body)
    }

    /// One PIN action (change, turn off, turn on, reset). The PIN is only in the request body, never logged or kept.
    /// `.outdated` = a daemon without the route (404).
    public func pinAction(_ action: PinAction) async throws -> PinOutcome {
        let r = try await post("/control/voice", body: action.requestBody(), timeout: 30)
        if r.status == 404 { return .outdated }
        if r.status == 400 { return .refused(PinOutcome.reason(from: r.body)) }
        try Self.check(r.status)
        return .done(try? JSONDecoder().decode(VoiceSettings.self, from: r.body))
    }

    // MARK: Phone-call gateway (nil means the daemon predates the routes: 404 or 503)

    public func gatewayView() async throws -> GatewayView? {
        let r = try await get("/control/voice/gateway", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(GatewayView.self, r.body)
    }

    public func startGatewayPairing() async throws -> GatewayPairResponse? {
        let r = try await post("/control/voice/gateway/pair", timeout: 15)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(GatewayPairResponse.self, r.body)
    }

    /// Returns false when the daemon has no such route.
    public func approveGateway(_ approve: Bool) async throws -> Bool {
        let r = try await post("/control/voice/gateway/approve", body: GatewayText.approveBody(approve), timeout: 15)
        if r.status == 404 || r.status == 503 { return false }
        try Self.check(r.status)
        return true
    }

    /// Asks the add-on to update itself through Home Assistant. `.unavailable` = a daemon without the route.
    public func updateGatewayAddon() async throws -> GatewayUpdateOutcome {
        let r = try await post("/control/voice/gateway/update", body: GatewayUpdate.requestBody, timeout: 75)
        return GatewayUpdate.outcome(status: r.status, body: r.body)
    }

    /// Asks the daemon to look for a newer add-on now.
    public func checkGatewayUpdate() async throws -> GatewayCheckOutcome {
        let r = try await post("/control/voice/gateway/check", body: GatewayCheck.requestBody, timeout: 30)
        return GatewayCheck.outcome(status: r.status, body: r.body)
    }

    /// Call history and the gateway's log; nil when the daemon predates the route or phone calls are not set up.
    public func voiceCalls() async throws -> CallsView? {
        let r = try await get("/control/voice/calls", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(CallsView.self, r.body)
    }

    public func telegramCandidates() async throws -> [TelegramCandidate]? {
        let r = try await get("/control/telegram/candidates", token: true)
        if r.status == 404 { return nil }
        try Self.check(r.status)
        return try decode(TelegramCandidatesBody.self, r.body).chats
    }

    /// Sends one real message to the linked chats. Only ever call this from the user's own tap.
    public func telegramTest() async throws -> TelegramTestResult? {
        let r = try await post("/control/telegram/test", timeout: 20)
        if r.status == 404 { return nil }
        // The daemon may answer a refusal with a body and a 4xx; read it when it is ours.
        if let result = try? JSONDecoder().decode(TelegramTestResult.self, from: r.body), r.status != 401, r.status != 403 { return result }
        try Self.check(r.status)
        return try decode(TelegramTestResult.self, r.body)
    }

    /// Sets the Telegram bot's profile picture to Squeak's logo. Only ever call this from the user's own tap.
    public func setTelegramAvatar() async -> BotAvatarOutcome {
        do {
            let r = try await post("/control/telegram/avatar", timeout: 30)
            return BotAvatarOutcome.from(status: r.status, body: r.body)
        } catch {
            return BotAvatarOutcome.from(error: error)
        }
    }

    // MARK: iPhone devices (RemoteBridge through /control/remote/*)

    /// nil when the daemon has no such route (404) or no phone channel behind it (503).
    public func remoteStatus() async throws -> RemoteStatus? {
        let r = try await get("/control/remote/status", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return try decode(RemoteStatus.self, r.body)
    }

    public func remoteApprove(deviceId: String) async throws -> Bool { try await remoteAction("approve", deviceId) }
    public func remoteReject(deviceId: String) async throws -> Bool { try await remoteAction("reject", deviceId) }
    public func remoteRevoke(deviceId: String) async throws -> Bool { try await remoteAction("revoke", deviceId) }
    public func remoteReset() async throws -> Bool { try await remoteAction("reset", nil) }

    /// nil when the daemon has no such route or no phone channel.
    public func remoteAccount() async throws -> AccountState? {
        let r = try await get("/control/remote/account", token: true)
        if r.status == 404 || r.status == 503 { return nil }
        try Self.check(r.status)
        return AccountState.decode(r.body)
    }

    /// The account's photo (JPEG) or nil: no photo, or no account. `refresh` asks the relay first.
    public func remoteAccountAvatar(refresh: Bool = false) async throws -> Data? {
        let r = try await get("/control/remote/account/avatar" + (refresh ? "?refresh=1" : ""), token: true)
        if r.status == 404 || r.status == 503 || r.body.isEmpty { return nil }
        try Self.check(r.status)
        return r.body
    }

    /// Links this Mac to the account the sign-in ticket belongs to.
    public func remoteAccountLink(ticket: String) async throws -> AccountLinkResult {
        let body = try JSONEncoder().encode(["ticket": ticket])
        let r = try await post("/control/remote/account/link", body: body, timeout: 20)
        if r.status == 404 { return AccountLinkResult(ok: false, email: nil, reason: "Update the Squeak service to sign in.") }
        if r.status == 401 || r.status == 403 { throw AdapterError.tokenRejected }
        return AccountLinkResult.decode(r.body)
    }

    /// The one-step sign-in: `{ ticket, token }` in one call (the daemon provisions, then links). A daemon without the route refuses
    /// the pair with its "could not be read" sentence, so they go separately, ticket first, as before.
    public func remoteAccountLink(ticket: String, token: String) async throws -> AccountLinkResult {
        let body = try JSONEncoder().encode(["ticket": ticket, "token": token])
        let r = try await post("/control/remote/account/link", body: body, timeout: 40)
        if r.status == 404 { return AccountLinkResult(ok: false, email: nil, reason: "Update the Squeak service to sign in.") }
        if r.status == 401 || r.status == 403 { throw AdapterError.tokenRejected }
        let out = AccountLinkResult.decode(r.body)
        if !out.ok, out.reason == AccountLinkResult.unreadable {
            let linked = try await remoteAccountLink(ticket: ticket)
            _ = try? await cloudSignIn(token: token)
            return linked
        }
        return out
    }

    /// Hands the daemon an account token (`{ token }`) so it provisions this Mac on Squeak's cloud.
    public func cloudSignIn(token: String) async throws -> AccountLinkResult {
        let body = try JSONEncoder().encode(["token": token])
        let r = try await post("/control/remote/account/link", body: body, timeout: 30)
        if r.status == 404 { return AccountLinkResult(ok: false, email: nil, reason: "Update the Squeak service to connect.") }
        if r.status == 401 || r.status == 403 { throw AdapterError.tokenRejected }
        return AccountLinkResult.decode(r.body)
    }

    /// Saves "Ask before adding my own devices". False when the daemon could not (or is older).
    public func remoteAccountSettings(askOwnDevices: Bool) async throws -> Bool {
        let body = try JSONEncoder().encode(["askOwnDevices": askOwnDevices])
        let r = try await post("/control/remote/account/settings", body: body)
        if r.status == 404 { return false }
        try Self.check(r.status)
        struct Ok: Decodable { var ok: Bool? }
        return (try? JSONDecoder().decode(Ok.self, from: r.body))?.ok ?? false
    }

    /// Saves "Keep recent chats in Squeak's cloud (encrypted)"; turning it off deletes the cloud copy. False when the
    /// daemon could not (or is older: its strict settings route refuses the key).
    public func remoteHistoryCloud(_ on: Bool) async throws -> Bool {
        let body = try JSONEncoder().encode(["keepHistoryInCloud": on])
        let r = try await post("/control/remote/account/settings", body: body)
        if r.status == 404 { return false }
        try Self.check(r.status)
        struct Ok: Decodable { var ok: Bool? }
        return (try? JSONDecoder().decode(Ok.self, from: r.body))?.ok ?? false
    }

    /// Unlinks the Squeak account. `reason` is the daemon's sentence when it could not.
    public func remoteAccountUnlink() async throws -> (ok: Bool, reason: String?) {
        let r = try await post("/control/remote/account/unlink")
        try Self.check(r.status)
        struct Out: Decodable { var ok: Bool?; var reason: String? }
        let o = try? JSONDecoder().decode(Out.self, from: r.body)
        return (o?.ok ?? false, o?.reason)
    }

    private func remoteAction(_ action: String, _ deviceId: String?) async throws -> Bool {
        let path = "/control/remote/\(action)" + (deviceId.map { "/" + Self.encode($0) } ?? "")
        let r = try await post(path)
        try Self.check(r.status)
        struct Ok: Decodable { var ok: Bool? }
        return (try? JSONDecoder().decode(Ok.self, from: r.body))?.ok ?? false
    }

    // MARK: Plumbing

    // Reached by the New chat extension (NewChat.swift) in this module.
    package var transportForControl: any HTTPTransport { transport }
    package func controlURL(_ pathAndQuery: String) -> URL { url(pathAndQuery) }
    package func getControl(_ path: String) async throws -> HTTPResponse { try await get(path, token: true) }
    package func postControl(_ path: String, body: Data) async throws -> HTTPResponse { try await post(path, body: body) }

    private static let pathAllowed: CharacterSet = {
        var s = CharacterSet.alphanumerics
        s.insert(charactersIn: "-._~:")
        return s
    }()

    static func encode(_ s: String) -> String {
        s.addingPercentEncoding(withAllowedCharacters: pathAllowed) ?? s
    }

    private func url(_ pathAndQuery: String) -> URL {
        URL(string: baseURL.absoluteString + pathAndQuery) ?? baseURL
    }

    private func get(_ path: String, token: Bool, extraHeaders: [String: String] = [:]) async throws -> HTTPResponse {
        var headers: [String: String] = extraHeaders
        if token {
            guard let t = tokenProvider() else { throw AdapterError.tokenMissing }
            headers["x-squeak-token"] = t
        }
        do {
            return try await transport.send(HTTPRequest(url: url(path), headers: headers, timeout: 5))
        } catch let e as TransportError {
            switch e {
            case .connectionRefused: throw AdapterError.daemonDown
            case .timedOut: throw AdapterError.timedOut
            case .connectionLost, .other: throw AdapterError.daemonDown
            }
        }
    }

    /// Starts (`minutes` nil: until ended), extends or ends the Mac's awake session
    /// (`POST /control/keep-awake`). Nil when it worked, else the daemon's reason.
    public func changeAwake(action: String, minutes: Int? = nil, lid: Bool = false) async -> String? {
        var body: [String: Any] = ["action": action]
        if let minutes { body["minutes"] = minutes }
        if lid { body["lid"] = true }
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return "Couldn't send that." }
        do {
            let r = try await post("/control/keep-awake", body: data)
            if (200..<300).contains(r.status) { return nil }
            if r.status == 401 || r.status == 403 { return "Squeak rejected the access token" }
            let reason = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            return (reason?["error"] as? String) ?? "Squeak couldn't change that."
        } catch {
            return "Squeak isn't running."
        }
    }

    /// Changes what a closed lid does during a lid-closed session (`action: "lid-actions"`); only the
    /// keys given change. Nil when it worked, else a reason.
    /// Changes switches of one mode: lid closed (the default), or with `open` what a session does with the lid open.
    public func setLidActions(_ settings: [String: Bool], open: Bool = false) async -> String? {
        var body: [String: Any] = ["action": "lid-actions", "settings": settings]
        if open { body["mode"] = "open" }
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return "Couldn't send that." }
        do {
            let r = try await post("/control/keep-awake", body: data)
            if (200..<300).contains(r.status) { return nil }
            if r.status == 401 || r.status == 403 { return "Squeak rejected the access token" }
            let reason = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            return (reason?["error"] as? String) ?? "Squeak couldn't change that."
        } catch {
            return "Squeak isn't running."
        }
    }

    /// Sets up hotspot failover (`POST /control/hotspot`): the iPhone hotspot's name and password (the daemon
    /// keeps the password in the login Keychain, and an empty `password` leaves the stored one alone), or
    /// clears it. Nil when it worked, else the daemon's reason. The password is never logged or kept here.
    public func setHotspot(ssid: String, password: String?, enabled: Bool = true) async -> String? {
        var body: [String: Any] = ["action": "configure", "ssid": ssid, "enabled": enabled]
        if let password, !password.isEmpty { body["password"] = password }
        return await hotspotCall(body)
    }

    public func clearHotspot() async -> String? { await hotspotCall(["action": "clear"]) }

    private func hotspotCall(_ body: [String: Any]) async -> String? {
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return "Couldn't send that." }
        do {
            let r = try await post("/control/hotspot", body: data)
            if (200..<300).contains(r.status) { return nil }
            if r.status == 401 || r.status == 403 { return "Squeak rejected the access token" }
            if r.status == 404 || r.status == 503 { return "This version of the Squeak service can't set up a hotspot. Update it first." }
            let reason = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            return (reason?["error"] as? String) ?? "Squeak couldn't change that."
        } catch {
            return "Squeak isn't running."
        }
    }

    /// The sudoers text lid-closed sessions need, built by the daemon for its own user
    /// (`GET /control/keep-awake/lid-rule`). Nil from a daemon without it.
    public func lidRule() async -> String? {
        guard let r = try? await get("/control/keep-awake/lid-rule", token: true), (200..<300).contains(r.status),
              let json = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any],
              json["path"] as? String == LidRule.path else { return nil }
        return json["rule"] as? String
    }

    /// The energy mode's sudoers text (`GET /control/power/rule`): exactly three `pmset -a powermode` commands.
    /// Nil from a daemon without it, or one naming any other path than `PowerRule`'s.
    public func powerRule() async -> String? {
        guard let r = try? await get("/control/power/rule", token: true), (200..<300).contains(r.status),
              let json = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any],
              json["path"] as? String == PowerRule.path else { return nil }
        return json["rule"] as? String
    }

    /// Applies an Automatic, Low Power or High Power choice through the daemon's existing PowerMode guard.
    public func setPowerMode(_ choice: String) async -> String? {
        guard ["auto", "low", "high"].contains(choice) else { return "That energy mode isn't available." }
        guard let data = try? JSONSerialization.data(withJSONObject: ["choice": choice]) else { return "Couldn't send that." }
        do {
            let r = try await post("/control/power", body: data)
            if (200..<300).contains(r.status) { return nil }
            if r.status == 401 || r.status == 403 { return "Squeak rejected the access token" }
            let reason = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            return (reason?["error"] as? String) ?? "Squeak couldn't change the energy mode."
        } catch AdapterError.tokenMissing { return "Squeak's access token was not found" }
        catch { return "Squeak isn't running." }
    }

    /// Asks the daemon to look for the energy mode rule again, right after it was installed.
    public func recheckPower() async {
        _ = try? await post("/control/keep-awake", body: Data(#"{"action":"recheck-power"}"#.utf8))
    }

    /// Fan control's sudoers rule (`GET /control/heat/fan-rule`); nil from a daemon without it, or one
    /// naming any other path than `FanRule`'s.
    public func fanRule() async -> String? {
        guard let r = try? await get("/control/heat/fan-rule", token: true), (200..<300).contains(r.status),
              let json = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any],
              json["path"] as? String == FanRule.path, json["helperPath"] as? String == FanRule.helperPath else { return nil }
        return json["rule"] as? String
    }

    // MARK: Chat and workspace actions

    /// The models a chat can run, as Conductor's picker lists them; empty when the daemon sends none.
    public func chatModels() async -> [DaemonChatModel] {
        guard let r = try? await get("/control/models", token: true), r.status == 200,
              let body = try? JSONDecoder().decode(DaemonChatModels.self, from: r.body) else { return [] }
        return body.models
    }

    /// Repositories a new workspace can be made in; nil from a daemon that cannot make one.
    public func workspaceRepos() async -> [DaemonRepo]? {
        struct Body: Decodable { var repos: [DaemonRepo]? }
        guard let r = try? await get("/control/workspace-repos", token: true), r.status == 200 else { return nil }
        return (try? JSONDecoder().decode(Body.self, from: r.body))?.repos
    }

    /// Conductor's Stop (`stop`), a new model (`setup`: model, thinking?, fast?) or a PR request (`pr`) for a
    /// Conductor chat. Nil when it worked, else why not, in words.
    public func chatAction(sessionId: String, action: String, body: [String: any Sendable] = [:]) async -> String? {
        await outcome("/control/session/\(Self.encode(sessionId))/\(action)", body: body).problem
    }

    /// Archive a workspace (`["action": "archive", "workspaceId": …]`) or make one (`["action": "create",
    /// "repoId": …]`). The new workspace's id, or why not.
    public func workspaceAction(_ body: [String: String]) async -> (workspaceId: String?, problem: String?) {
        await outcome("/control/workspace-action", body: body, timeout: 45)
    }

    private func outcome(_ path: String, body: [String: any Sendable], timeout: TimeInterval = 20) async -> (workspaceId: String?, problem: String?) {
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return (nil, "Couldn't send that.") }
        do {
            let r = try await post(path, body: data, timeout: timeout)
            if r.status == 401 || r.status == 403 { return (nil, "Squeak rejected the access token") }
            if r.status == 404 || r.status == 503 { return (nil, "Update Squeak on this Mac to do that from here.") }
            let reply = (try? JSONSerialization.jsonObject(with: r.body)) as? [String: Any]
            if reply?["ok"] as? Bool == true { return (reply?["workspaceId"] as? String, nil) }
            return (nil, (reply?["reason"] as? String) ?? "Squeak couldn't do that.")
        } catch {
            return (nil, "Squeak isn't running.")
        }
    }

    /// Asks the daemon to look for fan control again, right after it was installed.
    public func recheckFans() async {
        _ = try? await post("/control/keep-awake", body: Data(#"{"action":"recheck-fans"}"#.utf8))
    }

    /// Asks the daemon to look for the rule again, right after it was installed.
    public func recheckLidRule() async {
        _ = try? await post("/control/keep-awake", body: Data(#"{"action":"recheck-lid"}"#.utf8))
    }

    private func post(_ path: String, body: Data = Data("{}".utf8), timeout: TimeInterval = 8) async throws -> HTTPResponse {
        guard let t = tokenProvider() else { throw AdapterError.tokenMissing }
        do {
            return try await transport.send(HTTPRequest(
                method: "POST", url: url(path), headers: ["x-squeak-token": t, "content-type": "application/json"],
                body: body, timeout: timeout))
        } catch let e as TransportError {
            switch e {
            case .connectionRefused: throw AdapterError.daemonDown
            case .timedOut: throw AdapterError.timedOut
            case .connectionLost, .other: throw AdapterError.daemonDown
            }
        }
    }

    package static func check(_ status: Int) throws {
        if status == 401 || status == 403 { throw AdapterError.tokenRejected }
        guard (200..<300).contains(status) else { throw AdapterError.http(status) }
    }

    package func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) } catch { throw AdapterError.badResponse("unreadable \(T.self)") }
    }
}

struct DaemonSendDefaultBody: Decodable {
    let mode: SendMode
}

