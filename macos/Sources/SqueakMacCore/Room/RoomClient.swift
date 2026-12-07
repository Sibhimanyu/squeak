import Foundation

public enum RoomStreamEvent: Sendable, Equatable {
    case hello(latestSeq: Int)
    case post(RoomPost)
    /// A Task appeared or changed: upsert by id.
    case task(RoomTask)
    /// A duck's name, role or open state changed (`thread` frame): upsert by session id.
    case thread(RoomThread)
    /// A Member's stream only: whether the Owner's Mac is running (the sentence to show while it is not).
    case owner(offline: String?)
    /// A Member's stream only: what became of a decision they pressed (`decision` frame).
    case decision(MemberDecision)
    /// A Task's or Duck's view changed (`work` frame): the `WorkStore` takes it by version.
    case work(Work.Frame)
    /// A scope's attention changed (`attention` frame): the `AttentionStore` takes it.
    case attention(AttentionFrame)
    /// The stream (re)connected after a drop: read `since` what is held.
    case reconnected
}

/// What a Member's message came back as: it is in the cloud and will show in the Room when the Owner's Mac has applied it.
public struct RoomQueued: Sendable, Equatable {
    public var id: String
    /// True while the Owner's Mac is not running (the message waits there, in order).
    public var offline: Bool
    public var line: String?
    /// A Member's decision on a card: what the Member's daemon holds for it right away (pending), when it sent one.
    public var decision: MemberDecision? = nil
}

/// The pond room's routes on the session host (token-gated, same client as every /native route). A host without
/// them (404/501) answers nil, and the caller shows a quiet line instead of an error.
///
/// With `member: true` it is a Member's view of someone else's pond: the id is the pond's, the host answers from what the
/// Owner's Mac published (`/native/ponds/<id>/room`), and a message is queued for that Mac instead of posted.
public struct RoomClient: Sendable {
    let host: NativeHostClient
    let member: Bool
    public init(host: NativeHostClient, member: Bool = false) { self.host = host; self.member = member }

    private func path(_ id: String) -> String {
        member ? "/native/ponds/\(NativeHostClient.id(id))/room" : "/native/projects/\(NativeHostClient.id(id))/room"
    }

    public static func query(since: Int?, before: Int?, limit: Int?) -> String {
        var items: [String] = []
        if let since { items.append("since=\(since)") }
        if let before { items.append("before=\(before)") }
        if let limit { items.append("limit=\(limit)") }
        return items.isEmpty ? "" : "?" + items.joined(separator: "&")
    }

    /// nil from a host without the route.
    public func page(project: String, since: Int? = nil, before: Int? = nil, limit: Int? = nil) async throws -> RoomPage? {
        do {
            let data = try await host.call("GET", path(project) + Self.query(since: since, before: before, limit: limit), timeout: 15)
            do { return try JSONDecoder().decode(RoomPage.self, from: data) } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    public func send(project: String, text: String, level: RoomLevel = .room, attachments: [OutgoingAttachment] = [], context: RoomPostContext? = nil) async throws -> RoomPost {
        struct R: Decodable { var post: RoomPost }
        var fields: [String: NativeJSON] = ["text": .string(text), "level": .string(level.rawValue)]
        if !attachments.isEmpty { fields["attachments"] = RoomAttachmentDraft.wire(attachments) }
        if let context { fields["context"] = context.wire }
        let scope = "room-send|\(path(project))|\(level.rawValue)|\(text)|\(context.map { $0.kind.rawValue + $0.path } ?? "")|\(attachments.isEmpty ? "" : ActionKeyStore.fingerprint(fields["attachments"]!))"
        let data = try await host.keyed(scope) { key in
            var body = fields
            body["key"] = .string(key)
            return try await host.call("POST", path(project), body: .object(body), timeout: attachments.isEmpty ? 20 : 90, maybeSent: true)
        }
        do { return try JSONDecoder().decode(R.self, from: data).post } catch { throw NativeHostError.badResponse }
    }

    /// A Member's message: `POST /native/ponds/<id>/room { text }` answers 202 once it is in the cloud. With `replyTo` (a
    /// spec+plan card's post id) it is a comment on that card: the Owner's Mac delivers it to that Duck at its next turn.
    public func queue(pond: String, text: String, replyTo: String? = nil) async throws -> RoomQueued {
        var fields: [String: NativeJSON] = ["text": .string(text)]
        if let replyTo { fields["replyTo"] = .string(replyTo) }
        // The same words sent again after an uncertain failure carry the same key, so the Owner's Mac posts them once (18.4b).
        let scope = "room-queue|\(path(pond))|\(replyTo ?? "")|\(text)"
        let data = try await host.keyed(scope) { key in
            var body = fields
            body["key"] = .string(key)
            return try await host.call("POST", path(pond), body: .object(body), timeout: 20, maybeSent: true)
        }
        guard let j = NativeJSON.parse(String(decoding: data, as: UTF8.self)), let id = j["id"]?.string else { throw NativeHostError.badResponse }
        return RoomQueued(id: id, offline: j["offline"]?.bool ?? false, line: j["line"]?.string)
    }

    /// A comment on a duck's spec+plan card: `POST .../room { text, replyTo }`. The host delivers it to that duck at its next turn.
    public func comment(project: String, on cardId: String, text: String) async throws -> RoomPost {
        struct R: Decodable { var post: RoomPost }
        let scope = "room-comment|\(path(project))|\(cardId)|\(text)"
        let data = try await host.keyed(scope) { key in
            let fields: [String: NativeJSON] = ["text": .string(text), "replyTo": .string(cardId), "key": .string(key)]
            return try await host.call("POST", path(project), body: .object(fields), timeout: 20, maybeSent: true)
        }
        do { return try JSONDecoder().decode(R.self, from: data).post } catch { throw NativeHostError.badResponse }
    }

    /// A reply in a message's thread (19.5): `POST .../room { text, threadOf }`. The Owner's Mac only; a host with threads off refuses.
    public func reply(project: String, inThread rootId: String, text: String) async throws -> RoomPost {
        struct R: Decodable { var post: RoomPost }
        let fields: [String: NativeJSON] = ["text": .string(text), "threadOf": .string(rootId)]
        let data = try await host.call("POST", path(project), body: .object(fields), timeout: 20, maybeSent: true)
        do { return try JSONDecoder().decode(R.self, from: data).post } catch { throw NativeHostError.badResponse }
    }

    /// Your reaction to a post, toggled (19.5): `POST .../room/posts/<id>/reactions { emoji }` answers the post as it now is.
    public func react(project: String, postId: String, emoji: String) async throws -> RoomPost {
        struct R: Decodable { var post: RoomPost }
        let data = try await host.call("POST", path(project) + "/posts/" + NativeHostClient.id(postId) + "/reactions", body: .object(["emoji": .string(emoji)]), timeout: 15)
        do { return try JSONDecoder().decode(R.self, from: data).post } catch { throw NativeHostError.badResponse }
    }

    /// A thread's posts (19.5): its first post and every reply, a Duck's Task updates too. nil from a host without the route.
    public func thread(project: String, id rootId: String) async throws -> [RoomPost]? {
        struct R: Decodable { var posts: [Failable<RoomPost>] }
        do {
            let data = try await host.call("GET", path(project) + "/threads/" + NativeHostClient.id(rootId), timeout: 15)
            do { return try JSONDecoder().decode(R.self, from: data).posts.compactMap(\.value) } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    /// An attachment's bytes (`GET` its `url`, token-gated).
    public func attachment(_ a: RoomAttachment) async throws -> Data {
        guard a.url.hasPrefix("/native/") else { throw NativeHostError.badResponse }
        return try await host.call("GET", a.url, timeout: 60)
    }

    /// "Make task": `POST .../room/tasks { messageId }` answers 201 `{ task }`.
    public func makeJob(project: String, messageId: String) async throws -> RoomTask {
        let body: NativeJSON = .object(["messageId": .string(messageId)])
        return try Self.job(try await host.call("POST", path(project) + "/tasks", body: body, timeout: 20))
    }

    /// A Member's "Make task": `POST /native/ponds/<id>/room/tasks { messageId }` answers 202 once it is in the cloud; the Task shows
    /// when the Owner's Mac has made it (waiting for the Owner's approval unless the Member may start).
    public func queueTask(pond: String, messageId: String) async throws -> RoomQueued {
        let data = try await host.call("POST", path(pond) + "/tasks", body: .object(["messageId": .string(messageId)]), timeout: 20)
        guard let j = NativeJSON.parse(String(decoding: data, as: UTF8.self)), let id = j["id"]?.string else { throw NativeHostError.badResponse }
        return RoomQueued(id: id, offline: j["offline"]?.bool ?? false, line: j["line"]?.string)
    }

    /// What a decision on a card came to: the Owner's route answers the Task; a Member's is queued for the Owner's Mac (202).
    public enum Acted: Sendable, Equatable {
        case task(RoomTask)
        case queued(RoomQueued)
    }

    /// `POST .../room/tasks/<id>` on this client's route (a Member's goes to `/native/ponds/<id>/room/tasks/<taskId>`, same body).
    public func decide(project: String, jobId: String, action: RoomTaskAction, place: RoomTaskPlace? = nil, include: [String]? = nil) async throws -> Acted {
        let taskPath = path(project) + "/tasks/" + NativeHostClient.id(jobId)
        let base = action.body(place: place, include: include)
        let scope = "room-act|\(taskPath)|\(ActionKeyStore.fingerprint(base))"
        let data = try await host.keyed(scope) { key in
            var o: [String: NativeJSON] = [:]
            if case .object(let fields) = base { o = fields }
            o["key"] = .string(key)
            return try await host.call("POST", taskPath, body: .object(o), timeout: 20)
        }
        if !member { return .task(try Self.job(data)) }
        if let t = try? Self.job(data) { return .task(t) }
        let j = NativeJSON.parse(String(decoding: data, as: UTF8.self))
        return .queued(RoomQueued(
            id: j?["id"]?.string ?? "", offline: j?["offline"]?.bool ?? false, line: j?["line"]?.string, decision: Self.queuedDecision(data)))
    }

    /// Go / New thread / Just a note / Allow / No: `POST .../room/tasks/<id>`. A 409 carries its own sentence.
    public func act(project: String, jobId: String, action: RoomTaskAction, place: RoomTaskPlace? = nil, include: [String]? = nil) async throws -> RoomTask {
        let taskPath = path(project) + "/tasks/" + NativeHostClient.id(jobId)
        let base = action.body(place: place, include: include)
        let scope = "room-act|\(taskPath)|\(ActionKeyStore.fingerprint(base))"
        return try Self.job(try await host.keyed(scope) { key in
            var o: [String: NativeJSON] = [:]
            if case .object(let fields) = base { o = fields }
            o["key"] = .string(key)
            return try await host.call("POST", taskPath, body: .object(o), timeout: 20)
        })
    }

    /// Rename a duck or set its role: `PATCH /native/sessions/<id>/duck { name?, role? }` (null clears). Answers the chosen pair.
    @discardableResult
    public func patchDuck(sessionId: String, name: RoomDuckField = .unchanged, role: RoomDuckField = .unchanged) async throws -> (name: String?, role: String?) {
        var o: [String: NativeJSON] = [:]
        if let v = name.json { o["name"] = v }
        if let v = role.json { o["role"] = v }
        let data = try await host.call("PATCH", "/native/sessions/\(NativeHostClient.id(sessionId))/duck", body: .object(o), timeout: 15)
        let j = NativeJSON.parse(String(decoding: data, as: UTF8.self))
        return (j?["name"]?.string, j?["role"]?.string)
    }

    /// Put a duck open or closed through the one client call (`NativeHostClient.setDuckOpen`).
    public func setOpen(duckId: String, open: Bool) async throws {
        try await host.setDuckOpen(duckId, open: open)
    }

    /// The `decision` of a 202 body; nil from a host that sends none or a malformed one.
    static func queuedDecision(_ data: Data) -> MemberDecision? {
        struct W: Decodable { var decision: WorkWire.Lenient<MemberDecision>? }
        return (try? JSONDecoder().decode(W.self, from: data))?.decision?.value
    }

    /// The stream sends the bare Task; a wrapped `{ task }` is read too.
    static func streamedJob(_ data: Data) -> RoomTask? {
        struct W: Decodable { var task: RoomTask }
        if let j = try? JSONDecoder().decode(RoomTask.self, from: data) { return j }
        return (try? JSONDecoder().decode(W.self, from: data))?.task
    }

    static func job(_ data: Data) throws -> RoomTask {
        struct R: Decodable { var task: RoomTask }
        do { return try JSONDecoder().decode(R.self, from: data).task } catch { throw NativeHostError.badResponse }
    }

    /// `GET .../room/stream`: `hello`, then a `post` per new post. Reconnects until iteration stops; a reconnect
    /// yields `.reconnected` first so the caller refetches `since` its last seq. An absent route ends the stream.
    public func events(
        project: String, minBackoff: Duration = .seconds(1), maxBackoff: Duration = .seconds(10),
        sleep: @escaping @Sendable (Duration) async throws -> Void = { try await Task.sleep(for: $0) }
    ) -> AsyncStream<RoomStreamEvent> {
        let host = self.host
        let streamPath = path(project) + "/stream"
        return AsyncStream { continuation in
            let task = Task {
                var backoff = minBackoff
                var connectedBefore = false
                while !Task.isCancelled {
                    guard let token = host.tokenProvider() else {
                        try? await sleep(maxBackoff)
                        continue
                    }
                    let request = HTTPRequest(url: host.url(streamPath), headers: ["x-squeak-token": token, AttentionConnection.header: AttentionConnection.id], timeout: 90)
                    var parser = SSEParser()
                    var absent = false
                    do {
                        for try await line in host.lineSource(request) {
                            guard let frame = parser.feed(line) else { continue }
                            backoff = minBackoff
                            switch frame.event {
                            case "hello":
                                if connectedBefore { continuation.yield(.reconnected) }
                                connectedBefore = true
                                if let n = NativeJSON.parse(frame.data)?["latestSeq"]?.int { continuation.yield(.hello(latestSeq: n)) }
                            case "owner":
                                let j = NativeJSON.parse(frame.data)
                                continuation.yield(.owner(offline: j?["offline"]?.bool == true ? (j?["line"]?.string ?? "") : nil))
                            case "decision":
                                if let data = frame.data.data(using: .utf8), let d = MemberDecision.decode(data) { continuation.yield(.decision(d)) }
                            case "post":
                                if let data = frame.data.data(using: .utf8), let p = try? JSONDecoder().decode(RoomPost.self, from: data) {
                                    continuation.yield(.post(p))
                                }
                            // A `turn` frame is no longer drawn: it falls to the default below.
                            case "task":
                                if let data = frame.data.data(using: .utf8), let j = Self.streamedJob(data) { continuation.yield(.task(j)) }
                            case "thread":
                                if let data = frame.data.data(using: .utf8), let t = try? JSONDecoder().decode(RoomThread.self, from: data) {
                                    continuation.yield(.thread(t))
                                }
                            case "work":
                                if let data = frame.data.data(using: .utf8), let w = Work.Frame.decode(data) { continuation.yield(.work(w)) }
                            case "attention":
                                if let data = frame.data.data(using: .utf8), let a = AttentionFrame.decode(data) { continuation.yield(.attention(a)) }
                            default: break
                            }
                        }
                    } catch where PondsClient.isAbsent(error) {
                        absent = true
                    } catch {}
                    if Task.isCancelled || absent { break }
                    try? await sleep(backoff)
                    backoff = min(maxBackoff, backoff * 2)
                }
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}

/// 19.7: the person's place in one Pond's Room as the daemon holds it (`GET /native/room/unread`, `.../room/read`).
public struct RoomReadState: Sendable, Equatable, Decodable {
    public struct Mention: Sendable, Equatable, Decodable {
        public var seq: Int
        public var id: String
        public var author: String
        public var text: String
    }
    public var projectId: String
    public var readUpTo: Int?
    public var notifiedUpTo: Int?
    public var latestSeq: Int
    public var unread: Int
    public var mentions: Int
    /// The newest mention that has not notified and was not read; nil when none.
    public var mention: Mention?
    /// Attention's view of the Pond (`attention` on the unread route, additive: nil from a daemon without Attention) and its header counts.
    public var attention: AttentionView?
    public var header: AttentionHeader?

    public init(projectId: String, readUpTo: Int? = nil, notifiedUpTo: Int? = nil, latestSeq: Int = 0, unread: Int = 0, mentions: Int = 0, mention: Mention? = nil, attention: AttentionView? = nil, header: AttentionHeader? = nil) {
        self.projectId = projectId; self.readUpTo = readUpTo; self.notifiedUpTo = notifiedUpTo; self.latestSeq = latestSeq
        self.unread = unread; self.mentions = mentions; self.mention = mention; self.attention = attention; self.header = header
    }

    private enum CodingKeys: String, CodingKey { case projectId, readUpTo, notifiedUpTo, latestSeq, unread, mentions, mention, attention }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        projectId = try c.decode(String.self, forKey: .projectId)
        readUpTo = try? c.decode(Int.self, forKey: .readUpTo)
        notifiedUpTo = try? c.decode(Int.self, forKey: .notifiedUpTo)
        latestSeq = (try? c.decode(Int.self, forKey: .latestSeq)) ?? 0
        unread = (try? c.decode(Int.self, forKey: .unread)) ?? 0
        mentions = (try? c.decode(Int.self, forKey: .mentions)) ?? 0
        mention = try? c.decode(Mention.self, forKey: .mention)
        attention = try? c.decode(AttentionView.self, forKey: .attention)
        header = (try? c.nestedContainer(keyedBy: HeaderKey.self, forKey: .attention)).flatMap { try? $0.decode(AttentionHeader.self, forKey: .header) }
    }
    private enum HeaderKey: String, CodingKey { case header }
}

public extension RoomClient {
    /// nil from a host without the routes or with the flag off: the Room then keeps its own time-based divider.
    func readState(project: String) async throws -> RoomReadState? {
        guard !member else { return nil }
        do {
            let data = try await host.call("GET", "/native/projects/\(NativeHostClient.id(project))/room/read", timeout: 10)
            do { return try JSONDecoder().decode(RoomReadState.self, from: data) } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    /// Every Pond's state, for the sidebar and the mention notice; nil when the host serves none.
    func unreadAll() async throws -> [RoomReadState]? {
        struct R: Decodable { var ponds: [RoomReadState] }
        do {
            let data = try await host.call("GET", "/native/room/unread", timeout: 10)
            do { return try JSONDecoder().decode(R.self, from: data).ponds } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    /// Moves the person's `readUpTo` forward (the host never moves it back).
    func markRead(project: String, upTo seq: Int) async throws {
        _ = try await host.call("PUT", "/native/projects/\(NativeHostClient.id(project))/room/read", body: .object(["readUpTo": .number(Double(seq))]), timeout: 10)
    }

    /// Records that a mention up to `seq` has notified.
    func markNotified(project: String, upTo seq: Int) async throws {
        _ = try await host.call("PUT", "/native/projects/\(NativeHostClient.id(project))/room/notified", body: .object(["notifiedUpTo": .number(Double(seq))]), timeout: 10)
    }
}

public extension RoomClient {
    private func duckThreadPath(_ project: String, _ session: String) -> String {
        "/native/projects/\(NativeHostClient.id(project))/room/ducks/\(NativeHostClient.id(session))/thread"
    }

    /// A Duck's thread for the Room's panel: the daemon decides what is in it. nil from a Member's view (a Member reads a Duck through
    /// the pond's published chat) or a host without the route.
    func duckThread(projectId: String, sessionId: String) async throws -> DuckThread? {
        guard !member else { return nil }
        do {
            let data = try await host.call("GET", duckThreadPath(projectId, sessionId), timeout: 15)
            do { return try JSONDecoder().decode(DuckThread.self, from: data) } catch { throw NativeHostError.badResponse }
        } catch where PondsClient.isAbsent(error) { return nil }
    }

    /// Writes straight to that Duck's chat (a working Duck is steered, like the normal composer). With `quotePostId` the daemon
    /// quotes that Room post for the Duck; the Mac sends only the id. A Pond that refuses it answers its sentence as the error.
    @discardableResult
    func sendToDuckThread(projectId: String, sessionId: String, text: String, quotePostId: String? = nil, clientNonce: String? = nil) async throws -> DuckThreadSendResult {
        var fields: [String: NativeJSON] = ["text": .string(text)]
        if let quotePostId { fields["quotePostId"] = .string(quotePostId) }
        if let clientNonce { fields["clientNonce"] = .string(clientNonce) }
        let data = try await host.call("POST", duckThreadPath(projectId, sessionId), body: .object(fields), timeout: 20, maybeSent: true)
        do { return try JSONDecoder().decode(DuckThreadSendResult.self, from: data) } catch { throw NativeHostError.badResponse }
    }
}

/// A field of a duck PATCH: left alone, set, or cleared (null).
public enum RoomDuckField: Sendable, Equatable {
    case unchanged, set(String), clear
    var json: NativeJSON? {
        switch self { case .unchanged: nil; case .set(let s): .string(s); case .clear: .null }
    }
}
