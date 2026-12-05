import Foundation

// docs/ponds.md, "Host routes": every route the Mac calls, over the session host's token-gated HTTP (`x-squeak-token`,
// no CORS, under /native). Built against the contract, so a host without the routes answers nil from `ponds()` and the app behaves as it did before ponds.

public enum PondAnswerResult: Sendable, Equatable {
    case sent
    /// Another member holds the question (409); `message` is the host's own words, often who.
    case held(String?)
}

public struct PondsClient: Sendable {
    let host: NativeHostClient

    public init(host: NativeHostClient) { self.host = host }

    private static func p(_ pond: String) -> String { "/native/ponds/\(NativeHostClient.id(pond))" }
    private static func t(_ pond: String, _ thread: String) -> String { "\(p(pond))/threads/\(NativeHostClient.id(thread))" }

    /// Pond reads go to a relay that can take several seconds; the host answers within about 6 s, from its last read if it must.
    static let readTimeout: TimeInterval = 25

    func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do { return try JSONDecoder().decode(type, from: data) } catch { throw NativeHostError.badResponse }
    }

    /// True for the answers that mean "this host has no ponds": the Pond service is off (its routes are not mounted).
    static func isAbsent(_ error: Error) -> Bool {
        if case NativeHostError.http(let code, _) = error { return code == 404 || code == 501 }
        return false
    }

    // MARK: Ponds

    /// nil when the host has no pond routes. Any other failure throws.
    public func ponds() async throws -> [PondSummary]? {
        struct R: Decodable { var ponds: [Failable<PondSummary>]? }
        do { return try decode(R.self, try await host.call("GET", "/native/ponds", timeout: Self.readTimeout)).ponds?.compactMap(\.value) ?? [] }
        catch where Self.isAbsent(error) { return nil }
    }

    /// The list with whether the host has a cloud store an invite could publish to (`cloud` is absent when the host does not say: assume yes).
    public func listing() async throws -> (ponds: [PondSummary], cloud: Bool)? {
        struct R: Decodable { var ponds: [Failable<PondSummary>]?; var cloud: Bool? }
        do {
            let r = try decode(R.self, try await host.call("GET", "/native/ponds", timeout: Self.readTimeout))
            return (r.ponds?.compactMap(\.value) ?? [], r.cloud ?? true)
        } catch where Self.isAbsent(error) { return nil }
    }

    /// The pond directory: the one list every pond is drawn from (nil from a host without the route).
    public func directory() async throws -> PondDirectory? { try await host.directory() }

    /// The local pond of a project, by its project id (made once; the same one every time). A name is not a pond: the host
    /// refuses one. Nothing leaves this Mac.
    public func ensureLocal(projectId: String) async throws -> PondSummary {
        struct R: Decodable { var pond: PondSummary }
        return try decode(R.self, try await host.call("POST", "/native/ponds/local", body: .object(["projectId": .string(projectId)]), timeout: 30)).pond
    }

    public func create(name: String, projectId: String? = nil, rootPath: String? = nil) async throws -> PondSummary {
        struct R: Decodable { var pond: PondSummary }
        var body: [String: NativeJSON] = ["name": .string(name)]
        if let projectId { body["projectId"] = .string(projectId) }
        if let rootPath { body["rootPath"] = .string(rootPath) }
        return try decode(R.self, try await host.call("POST", "/native/ponds", body: .object(body), timeout: 30)).pond
    }

    /// nil when the pond is unknown to this host (404).
    public func detail(id: String) async throws -> PondDetail? {
        do { return try decode(PondDetail.self, try await host.call("GET", Self.p(id), timeout: Self.readTimeout)) }
        catch where Self.isAbsent(error) { return nil }
    }

    public func removeMember(pond: String, member: String) async throws {
        _ = try await host.call("DELETE", "\(Self.p(pond))/members/\(NativeHostClient.id(member))", timeout: 60)
    }

    /// Owner: member or viewer.
    public func setRole(pond: String, member: String, role: PondRole) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/members/\(NativeHostClient.id(member))/role", body: .object(["role": .string(role.rawValue)]), timeout: 60)
    }

    /// Owner: the Pond policy (`PondPermissions.body` / `overrideBody`); the daemon refuses anyone else with a sentence.
    public func setPolicy(pond: String, body: NativeJSON) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/policy", body: body, timeout: 60)
    }

    /// A member leaves.
    public func leave(pond: String) async throws { try await end(pond: pond, kind: .leave) }

    /// The one way a Pond ends (the daemon's PondEnding): the kind must be what the row's `endOffer` says. The daemon answers
    /// after every step finished; a failure carries its sentence and the half-done end resumes on the next press.
    public func end(pond: String, kind: PondEndKind) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/end", body: .object(["kind": .string(kind.rawValue)]), timeout: 120)
    }

    /// On my devices: makes the Pond shared (idempotent, resumable), lists it under the account and shares the project's chats. Invite
    /// shares by itself; this is for choosing "On my devices" without inviting. The chats go one at a time, so it can take a while.
    public func shareNow(pond: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/sharing", body: .object(["pondId": .string(pond)]), timeout: 180)
    }

    /// Back to Only on this Mac: the daemon ends the cloud copy and keeps the same Pond. Refused (409) with its own sentence while
    /// anyone else is in the Pond or an invite is waiting ("Remove everyone from Alpha first.").
    public func unshare(pond: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/unshare", body: .object(["pondId": .string(pond)]), timeout: 120)
    }

    /// A member ends one of their own devices here (409 for the only one: leave the pond instead).
    public func removeMyDevice(pond: String, deviceKeyId: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/devices/remove-mine", body: .object(["deviceKeyId": .string(deviceKeyId)]), timeout: 60)
    }

    /// Asks the account's ponds (those joined in a browser appear). Answers how many were asked; nil when the host has no Pond service.
    @discardableResult
    public func syncAccount() async throws -> Int? {
        struct R: Decodable { var asked: Int? }
        do { return try decode(R.self, try await host.call("POST", "/native/ponds/sync-account", body: .object([:]), timeout: 60)).asked }
        catch where Self.isAbsent(error) { return nil }
    }

    /// Settings › Your devices: the account's devices, this one marked. nil when the host has no Pond service.
    public func accountDevices() async throws -> [AccountDevice]? {
        struct R: Decodable { var devices: [Failable<AccountDevice>] }
        do { return try decode(R.self, try await host.call("GET", "/native/ponds/account-devices", timeout: 30)).devices.compactMap(\.value) }
        catch where Self.isAbsent(error) { return nil }
    }

    /// Removes one of the account's devices from the account and from every Pond.
    public func removeAccountDevice(id: String) async throws {
        _ = try await host.call("POST", "/native/ponds/account-devices/remove", body: .object(["deviceId": .string(id)]), timeout: 60)
    }

    public func rename(pond: String, name: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/rename", body: .object(["name": .string(name)]), timeout: 30)
    }

    /// Owner: ends the pond for everyone.
    public func deletePond(pond: String) async throws { try await end(pond: pond, kind: .delete) }

    public func rotateKey(pond: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/rotate-key", body: .object(["pondId": .string(pond)]), timeout: 120)
    }

    /// Clears a pond that ended for me (declined, expired, withdrawn, removed) from this Mac.
    public func forget(pond: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/forget", body: .object(["pondId": .string(pond)]), timeout: 30)
    }

    // MARK: People and invites (docs/spec.md "People and remote": one way in, an email)

    /// The Pond's people: members with presence and roles, and the relay's invite records. nil from a host without the route.
    public func people(pond: String) async throws -> PondPeople? {
        do { return try decode(PondPeople.self, try await host.call("GET", "\(Self.p(pond))/people", timeout: Self.readTimeout)) }
        catch where Self.isAbsent(error) { return nil }
    }

    /// Owner: one email invite per address, in the order asked. `ok` means the invite is written (the relay sends the email
    /// afterwards); an address that is already a Member, already invited or refused comes back with its `status` and a plain
    /// `message`. The call itself only fails when nothing could be asked.
    public func invite(pond: String, emails: [String], role: PondRole) async throws -> [PondInviteOutcome] {
        let body: [String: NativeJSON] = ["emails": .array(emails.map { .string($0) }), "role": .string(role.rawValue)]
        return try decode(PondInviteResults.self, try await host.call("POST", "\(Self.p(pond))/invites", body: .object(body), timeout: 90)).results
    }

    private func inviteCall(_ pond: String, _ invite: String, _ verb: String, body: [String: NativeJSON] = [:]) async throws -> PondInviteRecord {
        struct R: Decodable { var invite: PondInviteRecord }
        let path = "\(Self.p(pond))/invites/\(NativeHostClient.id(invite))/\(verb)"
        return try decode(R.self, try await host.call("POST", path, body: .object(body), timeout: 60)).invite
    }

    /// Owner: sends a pending invite's email again.
    public func resendInvite(pond: String, invite: String) async throws -> PondInviteRecord { try await inviteCall(pond, invite, "resend") }

    /// Owner: withdraws a pending invite.
    public func withdrawInvite(pond: String, invite: String) async throws -> PondInviteRecord { try await inviteCall(pond, invite, "withdraw") }

    /// Owner: a new invite to the same address after a decline, an expiry or a withdrawal; `role` keeps the old role when nil.
    public func inviteAgain(pond: String, invite: String, role: PondRole? = nil) async throws -> PondInviteRecord {
        try await inviteCall(pond, invite, "again", body: role.map { ["role": .string($0.rawValue)] } ?? [:])
    }

    /// The invitations for this Mac's account: to answer, and joined ones whose Pond is still opening, with whether the daemon
    /// could not read the cloud just now (`stale`). `fresh` makes it try the cloud before answering.
    /// nil when the host has no Pond service.
    public func invitations(fresh: Bool = false) async throws -> PondInvitationList? {
        do { return try decode(PondInvitationList.self, try await host.call("GET", "/native/ponds/invitations" + (fresh ? "?fresh=1" : ""), timeout: Self.readTimeout)) }
        catch where Self.isAbsent(error) { return nil }
    }

    /// Join: the host asks the relay and answers with the invitation's fresh view (already joined is success too). A refusal
    /// throws `PondInvitationRefusal`.
    @discardableResult
    public func joinInvitation(id: String) async throws -> PondInvitation? { try await answerInvitation(id, "join") }

    @discardableResult
    public func declineInvitation(id: String) async throws -> PondInvitation? { try await answerInvitation(id, "decline") }

    private func answerInvitation(_ id: String, _ verb: String) async throws -> PondInvitation? {
        struct R: Decodable { var invitation: PondInvitation? }
        let response = try await host.exchange("POST", "/native/ponds/invitations/\(NativeHostClient.id(id))/\(verb)", body: .object([:]), timeout: 60)
        let view = (try? JSONDecoder().decode(R.self, from: response.body))?.invitation
        guard (200..<300).contains(response.status) else {
            let said = (try? JSONDecoder().decode(NativeJSON.self, from: response.body))?["error"]?.string
            throw PondInvitationRefusal(sentence: ChatErrorText.hostSentence(status: response.status, message: said), invitation: view)
        }
        return view
    }

    // MARK: Threads

    /// An own thread on this Nest (needs a pond with a Git remote). The thread, when the host says it.
    /// `effort`, `permissionMode` and `split` are the fields a normal new thread sends; `isPrivate` publishes it private
    /// from the start (the host never shows it shared first).
    public func startThread(pond: String, text: String, agent: String, model: String, workspaceId: String? = nil,
                            effort: String? = nil, permissionMode: String? = nil, split: WorkSplit? = nil,
                            isPrivate: Bool = false, main: Bool = false, place: DuckPlace? = nil,
                            role: String? = nil, modelPicked: Bool = false) async throws -> PondStartResult {
        struct R: Decodable { var thread: PondThread?; var warning: PondStartWarning? }
        var body: [String: NativeJSON] = ["text": .string(text), "agent": .string(agent), "model": .string(model)]
        if let workspaceId { body["workspaceId"] = .string(workspaceId) }
        if let place { body["place"] = place.json } else if main { body["main"] = .bool(true) }
        if let effort { body["effort"] = .string(effort) }
        if let permissionMode { body["permissionMode"] = .string(permissionMode) }
        if let split, !split.isEmpty { body["split"] = split.nativeJSON }
        if isPrivate { body["private"] = .bool(true) }
        NativeHostClient.addRole(&body, role: role, modelPicked: modelPicked)
        let data = try await host.call("POST", "\(Self.p(pond))/threads", body: .object(body), timeout: 30)
        let made = try? JSONDecoder().decode(R.self, from: data)
        return PondStartResult(thread: made?.thread, warning: made?.warning)
    }

    /// Asks for what changed in a thread (and one file's patch). Someone else's thread answers `ready: false` with a request
    /// id to read once the pond says it changed; your own answers at once.
    public func requestChanges(pond: String, thread: String, path: String? = nil) async throws -> PondChangesReply {
        var body: [String: NativeJSON] = [:]
        if let path, !path.isEmpty { body["path"] = .string(path) }
        return try decode(PondChangesReply.self, try await host.call("POST", "\(Self.t(pond, thread))/changes", body: .object(body), timeout: 30))
    }

    /// The starter's answer to a request, or nil while it has not come (or it lapsed).
    public func changes(pond: String, thread: String, request: String) async throws -> PondChanges? {
        let r = try decode(PondChangesReply.self, try await host.call("GET", "\(Self.t(pond, thread))/changes?request=\(NativeHostClient.id(request))"))
        return r.ready ? r.result : nil
    }

    /// Asks the pond owner's Mac to start a thread (a pond with no Git remote, or "Run on their Mac"). The request id comes
    /// back; the thread shows up in the pond carrying it.
    public func requestStart(pond: String, text: String, agent: String, model: String, title: String? = nil) async throws -> String {
        struct R: Decodable { var requestId: String }
        var body: [String: NativeJSON] = ["text": .string(text), "agent": .string(agent), "model": .string(model)]
        if let title, !title.isEmpty { body["title"] = .string(title) }
        return try decode(R.self, try await host.call("POST", "\(Self.p(pond))/start", body: .object(body), timeout: 30)).requestId
    }

    /// A Member asks the Owner for an action their role is refused but a grant could lift (13.4a), `POST /ponds/:id/ask`. `key`
    /// is the idempotency key: a retry passes the same one. The daemon needs an agent and a model to start a Duck, so a
    /// start sends Claude and its default model (what the web does); a message to a Duck sends nothing extra.
    public func askOwner(pond: String, action: PondAction, text: String, key: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/ask", body: .object(Self.askBody(pond: pond, action: action, text: text, key: key)), timeout: 30)
    }

    static func askBody(pond: String, action: PondAction, text: String, key: String) -> [String: NativeJSON] {
        var body: [String: NativeJSON] = ["pondId": .string(pond), "action": .string(action.rawValue), "text": .string(text), "key": .string(key)]
        if action == .startDuck { body["agent"] = .string("claude"); body["model"] = .string("default") }
        return body
    }

    /// A Member withdraws their own open request, `POST /ponds/:id/requests/:key/withdraw`.
    public func withdrawAsk(pond: String, key: String) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/requests/\(NativeHostClient.id(key))/withdraw", body: .object(["pondId": .string(pond)]), timeout: 30)
    }

    /// Publishes a host chat as a shared thread.
    public func share(pond: String, sessionId: String, isPrivate: Bool = false) async throws {
        _ = try await host.call("POST", "\(Self.p(pond))/share", body: .object(["sessionId": .string(sessionId), "private": .bool(isPrivate)]), timeout: 30)
    }

    /// Owner: answer an open access request, `POST /ponds/:id/requests/:key/allow-once|always-allow|decline`. A decline may carry a
    /// one-line reason the Room tells the Member. Always allow is only ever sent from inside the app, never from a notification.
    public func answerRequest(pond: String, key: String, choice: AccessAnswer, reason: String? = nil) async throws {
        var body: [String: NativeJSON] = ["pondId": .string(pond)]
        if choice == .decline, let reason, !reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { body["reason"] = .string(reason) }
        _ = try await host.call("POST", "\(Self.p(pond))/requests/\(NativeHostClient.id(key))/\(choice.rawValue)", body: .object(body), timeout: 60)
    }

    public func setPrivate(pond: String, thread: String, isPrivate: Bool) async throws {
        _ = try await host.call("POST", "\(Self.t(pond, thread))/visibility", body: .object(["private": .bool(isPrivate)]))
    }

    public func events(pond: String, thread: String, after: Int) async throws -> ThreadEventPage {
        try decode(ThreadEventPage.self, try await host.call("GET", "\(Self.t(pond, thread))/events?after=\(max(0, after))"))
    }

    /// The host's word on the message: queued behind the starter's Mac, sent, or refused with its reason. Never retried: a
    /// timeout is `uncertain`.
    public func send(pond: String, thread: String, text: String, mode: SendMode) async throws -> PondSendResult {
        let r = try await host.call(
            "POST", "\(Self.t(pond, thread))/messages", body: .object(["text": .string(text), "mode": .string(mode.rawValue)]), timeout: 30,
            maybeSent: true)
        return (try? JSONDecoder().decode(PondSendResult.self, from: r)) ?? PondSendResult(state: .sent)
    }

    /// Starts (or renews) answering a question; the host answers who holds it.
    public func hold(pond: String, thread: String, requestId: String) async throws -> (ok: Bool, heldBy: String?) {
        do {
            let r = try await host.call("POST", "\(Self.t(pond, thread))/hold", body: .object(["requestId": .string(requestId)]))
            let json = try? JSONDecoder().decode(NativeJSON.self, from: r)
            return (json?["ok"]?.bool ?? true, json?["heldBy"]?.string)
        } catch NativeHostError.http(409, let message) {
            return (false, message)
        }
    }

    public func answer(pond: String, thread: String, requestId: String, answer: String) async throws -> PondAnswerResult {
        do {
            _ = try await host.call(
                "POST", "\(Self.t(pond, thread))/answers", body: .object(["requestId": .string(requestId), "answer": .string(answer)]), timeout: 20,
                maybeSent: true)
            return .sent
        } catch NativeHostError.http(409, let message) {
            return .held(message)
        }
    }

    /// `typingIn` is the thread the person is typing in (the host stores the id, not a flag); nil or empty says not typing.
    public func presence(pond: String, viewing: String?, typingIn: String?) async throws {
        var body: [String: NativeJSON] = [:]
        if let viewing, !viewing.isEmpty { body["viewing"] = .string(viewing) }
        if let typingIn, !typingIn.isEmpty { body["typing"] = .string(typingIn) }
        _ = try await host.call("POST", "\(Self.p(pond))/presence", body: .object(body))
    }

    // MARK: Stream

    /// The pond ids whose data changed, from `GET /ponds/stream` (`event: changed`, data `{ pondId }`, never content).
    /// A change only wakes a read: callers re-read through `detail` and `events`. Reconnects until iteration stops.
    public func changes(
        minBackoff: Duration = .seconds(1), maxBackoff: Duration = .seconds(10),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) -> AsyncStream<String> {
        let host = self.host
        return AsyncStream { continuation in
            let task = Task {
                var backoff = minBackoff
                while !Task.isCancelled {
                    guard let token = host.tokenProvider() else {
                        try? await sleep(maxBackoff)
                        continue
                    }
                    let request = HTTPRequest(url: host.url("/native/ponds/stream"), headers: ["x-squeak-token": token], timeout: 90)
                    var parser = SSEParser()
                    var absent = false
                    do {
                        for try await line in host.lineSource(request) {
                            guard let frame = parser.feed(line), frame.event == "changed" else { continue }
                            backoff = minBackoff
                            if let id = NativeJSON.parse(frame.data)?["pondId"]?.string { continuation.yield(id) }
                        }
                    } catch NativeHostError.http(let code, _) where code == 404 || code == 501 {
                        absent = true
                    } catch {}
                    if Task.isCancelled { break }
                    // An absent route will not appear on the next try; wait the long time.
                    try? await sleep(absent ? maxBackoff * 6 : backoff)
                    backoff = min(maxBackoff, backoff * 2)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
