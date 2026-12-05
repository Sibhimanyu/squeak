import Foundation
@testable import SqueakMacCore

/// A scripted Squeak session host for replay tests: serves the routes `NativeHostClient` calls from state the test
/// changes over time, in the shapes the real host sends (`src/native/server.ts`; the JSON keys are the ones the
/// recorded fixtures under Fixtures/native carry). No network. `down` is the host (or the daemon) not answering.
final class FakeNativeHost: HTTPTransport, @unchecked Sendable {
    struct Chat {
        var id: String
        var agent = "claude"
        var status = "idle"
        var background = 0
        /// The ducklings contract's `ducklings` field; nil = a host that predates it.
        var ducklings: [String: Any]?
        var ducklingDetails: [String: [String: Any]] = [:]
        var rows: [[String: Any]] = []
        var pending: [[String: Any]] = []
        var requests: [[String: Any]] = []
        var lastTurnEndedAt: Date?
        var updatedAt: Date
        /// The host's timeline log (`src/native/timeline-log.ts`), events in the wire shape, oldest first; nil = a host without the route.
        var timelineEvents: [[String: Any]]?
        /// What the host reports as the log's newest seq when it is not the last event's (a log that was reset).
        var timelineLastSeq: Int?
        /// The host writes the timeline itself as rows and statuses are added (see `projectTimeline`), and streams every frame.
        var projecting = false
        var sim = TimelineSim()
        /// The nonce of the send being handled (the POST's `clientNonce`), taken by the first event that send writes.
        var nonce: String?
    }

    /// What the host's `TimelineProjector` (src/native/timeline.ts) keeps of the open turn.
    struct TimelineSim {
        var turn: String?
        var lastText: String?
        var tools: [String: String] = [:]
        var blocks: [String: Int] = [:]
        var stopped = false
        var failure: String?
        /// Queued prompts the host holds, by pending id: the text a later `turn.started` starts from.
        var queued: Set<String> = []
        var startsFromQueued: String?
        var steerLabels: [Int: (text: String, nonce: String?)] = [:]
    }

    private let lock = NSLock()
    private var chats: [String: Chat] = [:]
    private var _down = false
    private var _failSends = 0
    private var _recording = false
    private var _outbox: [NativeEvent] = []
    private var _log: [String] = []
    private var _queries: [String] = []
    private var _timelineFailures = 0
    private var _streamed: [NativeEvent] = []
    private let clock: any BrokerClock
    /// What a POST /messages does; the default is an idle chat taking the message and starting to work.
    var onSend: @Sendable (FakeNativeHost, String, String, SendMode) -> Bool = { host, id, text, mode in
        host.defaultSend(id, text, mode)
    }

    init(clock: any BrokerClock) { self.clock = clock }

    var down: Bool {
        get { lock.withLock { _down } }
        set { lock.withLock { _down = newValue } }
    }
    /// The next this-many POST /messages are refused at the connection (the host restarting), then it answers again.
    var failNextSends: Int {
        get { lock.withLock { _failSends } }
        set { lock.withLock { _failSends = newValue } }
    }
    /// The next this-many timeline reads fail at the connection (the host busy or restarting), then it answers again.
    var failNextTimelineReads: Int {
        get { lock.withLock { _timelineFailures } }
        set { lock.withLock { _timelineFailures = newValue } }
    }
    /// "METHOD /path" of every request that reached a route.
    var log: [String] { lock.withLock { _log } }
    /// Every request as `METHOD path?query`, for tests that assert on what was asked for (a `since=`), not just where.
    var requests: [String] { lock.withLock { _queries } }

    func addChat(_ id: String, agent: String = "claude") {
        lock.withLock { chats[id] = Chat(id: id, agent: agent, updatedAt: clock.now()) }
    }

    /// What the host streams as a result of a request the Mac made (rows and statuses its handler wrote): the app's
    /// stream delivers these; a test's own `deliver` passes the ones it scripts itself.
    func takeOutbox() -> [NativeEvent] { lock.withLock { defer { _outbox = [] }; return _outbox } }

    /// A frame the host streams for a chat whose timeline it writes.
    private func stream(_ id: String, _ e: NativeEvent) {
        lock.withLock { if chats[id]?.projecting == true { _streamed.append(e) } }
    }

    private func record(_ e: NativeEvent) -> NativeEvent {
        lock.withLock { if _recording { _outbox.append(e) } }
        return e
    }

    /// What the host reports as the chat's helpers (`running` and the items), or nil to omit the field.
    func setDucklings(_ id: String, items: [[String: Any]]?) {
        lock.withLock {
            chats[id]!.ducklings = items.map { ["running": $0.filter { $0["status"] as? String == "running" }.count, "items": $0] }
        }
    }

    func setDucklingDetail(_ id: String, task: String, _ detail: [String: Any]) { lock.withLock { chats[id]!.ducklingDetails[task] = detail } }

    /// Gives the chat a timeline log (an empty one unless `events` are given); a chat without one answers 404 for the route.
    func setTimeline(_ id: String, events: [[String: Any]] = [], lastSeq: Int? = nil) {
        modify(id) { $0.timelineEvents = events; $0.timelineLastSeq = lastSeq }
    }

    /// Appends events to the chat's log, as the host writes them.
    func appendTimeline(_ id: String, _ events: [[String: Any]]) { modify(id) { $0.timelineEvents = ($0.timelineEvents ?? []) + events } }

    /// The host writes this chat's timeline log as rows, statuses and pending items are added, in the shapes of
    /// `TimelineProjector` (a prompt starts a turn, a steer is a step of the running turn, a queued prompt waits, a reply
    /// is `reply.done`, a status that ends the turn writes `turn.ended`), and every frame it would stream is kept for
    /// `takeStreamed`.
    func projectTimeline(_ id: String) {
        modify(id) { $0.timelineEvents = $0.timelineEvents ?? []; $0.projecting = true }
    }

    /// Every frame the host streamed since the last call, in the order it wrote them: a row's message frame, then the
    /// timeline frames it produced.
    func takeStreamed() -> [NativeEvent] { lock.withLock { defer { _streamed = [] }; return _streamed } }

    /// What a stream opened `after` message seq and `timelineAfter` timeline seq sends first (`stream` in src/native/server.ts):
    /// the rows after `after`, the status, the open requests, then the timeline events after `timelineAfter`.
    func replayFrames(_ id: String, after: Int, timelineAfter: Int?) -> [NativeEvent] {
        let c = chat(id)
        var out: [NativeEvent] = []
        for row in c.rows where (row["seq"] as! Int) > after {
            out.append(.message(try! JSONDecoder().decode(NativeMessage.self, from: JSONSerialization.data(withJSONObject: row))))
        }
        out.append(.status(c.status))
        for r in c.requests { out.append(.request(try! JSONDecoder().decode(NativeRequest.self, from: JSONSerialization.data(withJSONObject: r)))) }
        if let timelineAfter {
            for e in c.timelineEvents ?? [] where (e["seq"] as! Int) > timelineAfter {
                out.append(.timeline(try! JSONDecoder().decode(TimelineEvent.self, from: JSONSerialization.data(withJSONObject: e))))
            }
        }
        return out
    }

    // MARK: Projection

    private enum Projected {
        case row(seq: Int, role: String, kind: String, payload: [String: Any])
        case status(String, turnEnded: Bool)
        case pendingAdded([String: Any])
        case pendingRemoved(id: String, consumed: Bool, seq: Int?)
    }

    private static func clip(_ s: String, _ n: Int) -> String { s.count <= n ? s : String(s.prefix(n - 1)) + "…" }

    /// `describeClaudeTool` (src/fleet/activity.ts) for the tools the replays use.
    private static func describe(_ name: String, _ input: [String: Any]) -> String {
        let base = (input["file_path"] as? String).map { ($0 as NSString).lastPathComponent }
        switch name {
        case "Bash":
            let command = (input["command"] as? String ?? "").split(separator: "\n").first.map(String.init) ?? ""
            let label = (input["description"] as? String) ?? (command.isEmpty ? "Run a command" : "Run \(command)")
            return clip(input["run_in_background"] as? Bool == true ? "\(label) (in the background)" : label, 120)
        case "Read": return base.map { "Read \($0)" } ?? "Read a file"
        case "Edit", "MultiEdit": return base.map { "Edit \($0)" } ?? "Edit a file"
        case "Write": return base.map { "Write \($0)" } ?? "Write a file"
        case "Agent", "Task":
            return clip("Start \(input["description"] as? String ?? "a duckling")\(input["run_in_background"] as? Bool == true ? " in the background" : "")", 120)
        default: return clip("Use \(name)", 120)
        }
    }

    /// Writes the timeline events a row, status or pending change produces, and streams them after the frame itself.
    private func project(_ id: String, _ what: Projected) {
        let at = Self.iso(clock.now())
        lock.withLock {
            guard chats[id]!.projecting else { return }
            var out: [NativeEvent] = []
            func write(_ c: inout Chat, _ body: [String: Any]) {
                var e = body
                e["seq"] = (c.timelineEvents?.last?["seq"] as? Int ?? 0) + 1
                e["at"] = at
                c.timelineEvents = (c.timelineEvents ?? []) + [e]
                out.append(.timeline(try! JSONDecoder().decode(TimelineEvent.self, from: JSONSerialization.data(withJSONObject: e))))
            }
            func begin(_ c: inout Chat, seq: Int, text: String, auto: Bool) {
                if let open = c.sim.turn { end(&c, open: open, stopped: true) }
                let turn = auto ? "a\(seq)" : "t\(seq)"
                c.sim.turn = turn; c.sim.lastText = nil; c.sim.tools = [:]; c.sim.blocks = [:]; c.sim.stopped = false; c.sim.failure = nil
                var e: [String: Any] = ["type": "turn.started", "turnId": turn, "promptMessageId": auto ? "auto-\(seq)" : "native-\(seq)", "text": text]
                if auto { e["auto"] = true }
                if !auto, let n = c.nonce { e["clientNonce"] = n; c.nonce = nil }
                if let q = c.sim.startsFromQueued { e["queuedId"] = q; c.sim.startsFromQueued = nil }
                write(&c, e)
            }
            func end(_ c: inout Chat, open: String, stopped: Bool) {
                var e: [String: Any] = ["type": "turn.ended", "turnId": open, "outcome": (stopped || c.sim.stopped) ? "stopped" : "done"]
                if let f = c.sim.failure { e["error"] = f }
                if let r = c.sim.lastText { e["replyMessageId"] = r }
                c.sim.turn = nil
                write(&c, e)
            }
            func ensureTurn(_ c: inout Chat, seq: Int) -> String {
                if c.sim.turn == nil { begin(&c, seq: seq, text: "", auto: true) }
                return c.sim.turn!
            }
            func step(_ c: inout Chat, _ turn: String, _ stepId: String, _ kind: String, _ label: String, _ status: String, detail: [String: Any]? = nil) {
                var e: [String: Any] = ["type": "step.updated", "turnId": turn, "stepId": stepId, "kind": kind, "label": label, "status": status]
                if let detail { e["detail"] = detail }
                write(&c, e)
            }
            func steerStep(_ c: inout Chat, _ turn: String, seq: Int, status: String) {
                guard let held = c.sim.steerLabels[seq] else { return }
                var detail: [String: Any] = ["text": held.text, "messageId": "native-\(seq)"]
                if let n = held.nonce { detail["clientNonce"] = n }
                step(&c, turn, "steer-\(seq)", "steer", Self.clip(held.text, 400), status, detail: detail)
            }
            func content(_ payload: [String: Any]) -> [[String: Any]] {
                ((payload["message"] as? [String: Any])?["content"] as? [[String: Any]]) ?? []
            }

            switch what {
            case .row(let seq, let role, let kind, let payload):
                var c = chats[id]!
                defer { chats[id] = c }
                switch (role, kind) {
                case (_, "user/text"):
                    let text = payload["text"] as? String ?? ""
                    if let turn = c.sim.turn {
                        c.sim.steerLabels[seq] = (text, c.nonce); c.nonce = nil
                        steerStep(&c, turn, seq: seq, status: "done")
                    } else { begin(&c, seq: seq, text: text, auto: false) }
                case (_, "assistant"):
                    let turn = ensureTurn(&c, seq: seq)
                    let msgId = "row-\(seq)"
                    var textBlocks = 0
                    for block in content(payload) {
                        let n = c.sim.blocks[msgId] ?? 0
                        c.sim.blocks[msgId] = n + 1
                        let key = "\(msgId):\(n)"
                        switch block["type"] as? String {
                        case "text":
                            let text = block["text"] as? String ?? ""
                            let mid = textBlocks == 0 ? "native-\(seq)" : "native-\(seq)-\(textBlocks)"
                            textBlocks += 1
                            guard !text.trimmingCharacters(in: .whitespaces).isEmpty else { continue }
                            c.sim.lastText = mid
                            write(&c, ["type": "reply.done", "turnId": turn, "messageId": mid, "blockKey": key, "text": text])
                        case "thinking":
                            let text = (block["thinking"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                            step(&c, turn, key, "thinking", text.isEmpty ? "Thinking…" : Self.clip(text, 200), "done", detail: text.isEmpty ? nil : ["text": text])
                        case "tool_use":
                            guard let tid = block["id"] as? String, let name = block["name"] as? String else { continue }
                            let label = Self.describe(name, block["input"] as? [String: Any] ?? [:])
                            c.sim.tools[tid] = label
                            step(&c, turn, tid, "tool", label, "running")
                        default: break
                        }
                    }
                case ("user", "user"):
                    guard let turn = c.sim.turn else { break }
                    for block in content(payload) where block["type"] as? String == "tool_result" {
                        guard let tid = block["tool_use_id"] as? String, let label = c.sim.tools[tid] else { continue }
                        step(&c, turn, tid, "tool", label, block["is_error"] as? Bool == true ? "failed" : "done")
                    }
                case (_, "system/error"):
                    let text = payload["text"] as? String ?? ""
                    if text.lowercased().contains("aborted by user") { c.sim.stopped = true } else { c.sim.failure = Self.clip(text, 400) }
                default: break
                }
            case .status(_, let turnEnded):
                var c = chats[id]!
                defer { chats[id] = c }
                if turnEnded, let open = c.sim.turn { end(&c, open: open, stopped: false) }
            case .pendingAdded(let item):
                var c = chats[id]!
                defer { chats[id] = c }
                let pid = item["id"] as? String ?? ""
                switch item["state"] as? String {
                case "queued":
                    c.sim.queued.insert(pid)
                    var e: [String: Any] = ["type": "prompt.queued", "queuedId": pid, "text": item["text"] as? String ?? ""]
                    if let n = c.nonce { e["clientNonce"] = n; c.nonce = nil }
                    write(&c, e)
                case "steering":
                    if let seq = item["seq"] as? Int, let turn = c.sim.turn { steerStep(&c, turn, seq: seq, status: "running") }
                default: break
                }
            case .pendingRemoved(let pid, let consumed, let seq):
                var c = chats[id]!
                defer { chats[id] = c }
                if c.sim.queued.remove(pid) != nil {
                    if consumed { c.sim.startsFromQueued = pid } else { write(&c, ["type": "prompt.dequeued", "queuedId": pid]) }
                } else if consumed, let seq, let turn = c.sim.turn {
                    steerStep(&c, turn, seq: seq, status: "done")
                }
            }
            _streamed += out
        }
    }

    /// `GET /native/sessions/:id/timeline`, in the shapes of `timelinePage` (`since`, or `turns` / `before`).
    private func timelinePage(_ id: String, _ q: [String: String]) -> [String: Any] {
        let (events, forced) = lock.withLock { (chats[id]!.timelineEvents ?? [], chats[id]!.timelineLastSeq) }
        func seq(_ e: [String: Any]) -> Int { e["seq"] as! Int }
        let lastSeq = forced ?? events.last.map(seq) ?? 0
        if let since = q["since"].flatMap(Int.init) {
            return ["events": Array(events.filter { seq($0) > since }.prefix(Int(q["limit"] ?? "") ?? 1000)), "lastSeq": lastSeq, "hasEarlier": false]
        }
        let n = max(1, min(Int(q["turns"] ?? "") ?? 12, 200))
        let before = q["before"].flatMap(Int.init) ?? Int.max
        let starts = events.filter { $0["type"] as? String == "turn.started" && seq($0) < before }.map(seq).sorted(by: >).prefix(n)
        guard let from = starts.last else { return ["events": [], "lastSeq": lastSeq, "hasEarlier": false] }
        let page = events.filter { seq($0) >= from && seq($0) < before }
        let earlier = events.contains { $0["type"] as? String == "turn.started" && seq($0) < from }
        return ["events": page, "lastSeq": lastSeq, "hasEarlier": earlier]
    }

    func chat(_ id: String) -> Chat { lock.withLock { chats[id]! } }

    func modify(_ id: String, _ change: (inout Chat) -> Void) { lock.withLock { change(&chats[id]!) } }

    // MARK: Writing the host's state (each returns the stream event the host would send)

    @discardableResult
    func addRow(_ id: String, role: String, kind: String, _ payload: [String: Any]) -> NativeEvent {
        let now = clock.now()
        let (seq, json): (Int, [String: Any]) = lock.withLock {
            let seq = (chats[id]!.rows.last?["seq"] as? Int ?? 0) + 1
            let row: [String: Any] = [
                "seq": seq, "sessionId": id, "role": role, "kind": kind, "payload": payload,
                "createdAt": Self.iso(now),
            ]
            chats[id]!.rows.append(row)
            chats[id]!.updatedAt = now
            return (seq, row)
        }
        let data = try! JSONSerialization.data(withJSONObject: json)
        let event = record(.message(try! JSONDecoder().decode(NativeMessage.self, from: data)))
        stream(id, event)
        project(id, .row(seq: seq, role: role, kind: kind, payload: payload))
        return event
    }

    @discardableResult func user(_ id: String, _ text: String, steered: Bool = false) -> NativeEvent {
        addRow(id, role: "user", kind: "user/text", steered ? ["text": text, "steered": true] : ["text": text])
    }

    @discardableResult func say(_ id: String, _ text: String) -> NativeEvent {
        addRow(id, role: "agent", kind: "assistant", ["message": ["content": [["type": "text", "text": text]]]])
    }

    @discardableResult func think(_ id: String, _ text: String) -> NativeEvent {
        addRow(id, role: "agent", kind: "assistant", ["message": ["content": [["type": "thinking", "thinking": text]]]])
    }

    @discardableResult func tool(_ id: String, toolId: String, name: String, input: [String: Any]) -> NativeEvent {
        addRow(id, role: "agent", kind: "assistant", ["message": ["content": [["type": "tool_use", "id": toolId, "name": name, "input": input]]]])
    }

    @discardableResult func toolResult(_ id: String, toolId: String, _ content: String, extra: [String: Any] = [:]) -> NativeEvent {
        var payload: [String: Any] = ["message": ["content": [["type": "tool_result", "tool_use_id": toolId, "content": content]]]]
        for (k, v) in extra { payload[k] = v }
        return addRow(id, role: "user", kind: "user", payload)
    }

    @discardableResult func interrupted(_ id: String) -> NativeEvent {
        addRow(id, role: "user", kind: "user", ["message": ["content": [["type": "text", "text": "[Request interrupted by user]"]]]])
    }

    @discardableResult func aborted(_ id: String) -> NativeEvent { addRow(id, role: "system", kind: "system/error", ["text": "aborted by user"]) }

    @discardableResult
    func setStatus(_ id: String, _ status: String, background: Int? = nil, turnEnded: Bool = false) -> NativeEvent {
        let now = clock.now()
        lock.withLock {
            chats[id]!.status = status
            if let background { chats[id]!.background = background }
            if turnEnded { chats[id]!.lastTurnEndedAt = now }
            chats[id]!.updatedAt = now
        }
        let event = record(.status(status))
        stream(id, event)
        project(id, .status(status, turnEnded: turnEnded))
        return event
    }

    /// A message waiting beside the running turn (`state`: queued or steering; a steer's `seq` is its transcript row).
    @discardableResult
    func addPending(_ id: String, _ pid: String, text: String, state: String, seq: Int? = nil, waitingFor: String? = nil) -> NativeEvent {
        var j: [String: Any] = ["id": pid, "text": text, "state": state, "createdAt": Self.iso(clock.now()), "held": false]
        if let seq { j["seq"] = seq }
        if let waitingFor { j["waitingFor"] = waitingFor }
        lock.withLock { chats[id]!.pending.append(j) }
        let data = try! JSONSerialization.data(withJSONObject: j)
        let event = record(.pending(.add(try! JSONDecoder().decode(NativePendingItem.self, from: data))))
        stream(id, event)
        project(id, .pendingAdded(j))
        return event
    }

    @discardableResult
    func removePending(_ id: String, _ pid: String, consumed: Bool, seq: Int? = nil) -> NativeEvent {
        lock.withLock { chats[id]!.pending.removeAll { $0["id"] as? String == pid } }
        let event = record(.pending(.remove(id: pid, consumed: consumed, seq: seq)))
        stream(id, event)
        project(id, .pendingRemoved(id: pid, consumed: consumed, seq: seq))
        return event
    }

    /// An open AskUserQuestion: the host streams a `request` frame and lists it under /requests.
    @discardableResult
    func askQuestion(_ id: String, rid: String, question: String, options: [String]) -> NativeEvent {
        let j: [String: Any] = [
            "id": rid, "sessionId": id, "kind": "question",
            "payload": [
                "toolName": "AskUserQuestion", "displayName": "AskUserQuestion", "toolUseID": "tu-\(rid)",
                "input": ["questions": [["question": question, "header": "Pick", "multiSelect": false,
                                         "options": options.map { ["label": $0, "description": ""] }]]],
            ] as [String: Any],
            "createdAt": Self.iso(clock.now()),
        ]
        lock.withLock { chats[id]!.requests.append(j) }
        let data = try! JSONSerialization.data(withJSONObject: j)
        let event = NativeEvent.request(try! JSONDecoder().decode(NativeRequest.self, from: data))
        stream(id, event)
        return event
    }

    @discardableResult
    func requestResolvedEvent(_ rid: String, chat id: String = "c1") -> NativeEvent {
        let event = NativeEvent.requestResolved(rid)
        stream(id, event)
        return event
    }

    // MARK: Routes

    func defaultSend(_ id: String, _ text: String, _ mode: SendMode) -> Bool {
        if chat(id).status == "idle" || chat(id).status == "error" {
            user(id, text)
            setStatus(id, "working")
            return false
        }
        addPending(id, "q\(chat(id).pending.count + 1)", text: text, state: "queued")
        return true
    }

    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        let path = request.url.path
        let query = request.url.query ?? ""
        lock.withLock { _log.append("\(request.method) \(path)"); _queries.append("\(request.method) \(path)" + (query.isEmpty ? "" : "?\(query)")) }
        if down { throw TransportError.connectionRefused }
        let parts = path.split(separator: "/").map(String.init)  // native sessions <id> [what] [...]
        func ok(_ object: Any) -> HTTPResponse {
            HTTPResponse(status: 200, body: try! JSONSerialization.data(withJSONObject: object))
        }
        guard parts.count >= 2, parts[0] == "native" else { return HTTPResponse(status: 404, body: Data(#"{"error":"not found"}"#.utf8)) }
        if parts[1] == "projects" { return ok(["projects": []]) }
        if parts[1] == "requests", parts.count == 3, request.method == "POST" {
            lock.withLock {
                for id in chats.keys {
                    if chats[id]!.requests.contains(where: { $0["id"] as? String == parts[2] }) {
                        chats[id]!.requests.removeAll { $0["id"] as? String == parts[2] }
                        chats[id]!.status = "working"
                    }
                }
            }
            return ok(["ok": true])
        }
        guard parts[1] == "sessions" else { return HTTPResponse(status: 404) }
        if parts.count == 2 { return ok(["sessions": lock.withLock { chats.values.sorted { $0.id < $1.id }.map(sessionJSON) }]) }
        let id = parts[2]
        guard lock.withLock({ chats[id] != nil }) else { return HTTPResponse(status: 404, body: Data(#"{"error":"no such session"}"#.utf8)) }
        if parts.count == 3 { return ok(["session": lock.withLock { sessionJSON(chats[id]!) }]) }
        switch (request.method, parts[3]) {
        case ("GET", "messages"):
            let q = Dictionary(uniqueKeysWithValues: query.split(separator: "&").compactMap { kv -> (String, String)? in
                let p = kv.split(separator: "=", maxSplits: 1).map(String.init)
                return p.count == 2 ? (p[0], p[1]) : nil
            })
            let limit = Int(q["limit"] ?? "") ?? 500
            let rows = lock.withLock { chats[id]!.rows }
            if let after = q["after"].flatMap(Int.init) {
                return ok(["messages": Array(rows.filter { ($0["seq"] as! Int) > after }.prefix(limit))])
            }
            let before = q["before"].flatMap(Int.init) ?? Int.max
            return ok(["messages": Array(rows.filter { ($0["seq"] as! Int) < before }.suffix(limit))])
        case ("GET", "timeline"):
            let q = Dictionary(uniqueKeysWithValues: query.split(separator: "&").compactMap { kv -> (String, String)? in
                let p = kv.split(separator: "=", maxSplits: 1).map(String.init)
                return p.count == 2 ? (p[0], p[1]) : nil
            })
            guard lock.withLock({ chats[id]!.timelineEvents != nil }) else {
                return HTTPResponse(status: 404, body: Data(#"{"error":"not found"}"#.utf8))
            }
            let fail = lock.withLock { () -> Bool in
                guard _timelineFailures > 0 else { return false }
                _timelineFailures -= 1
                return true
            }
            if fail { throw TransportError.connectionRefused }
            return ok(timelinePage(id, q))
        case ("GET", "pending"): return ok(["pending": lock.withLock { chats[id]!.pending }])
        case ("GET", "queue"): return ok(["queue": []])
        case ("GET", "requests"): return ok(["requests": lock.withLock { chats[id]!.requests }])
        case ("POST", "warm"): return ok([:])
        case ("POST", "messages"):
            let refuse = lock.withLock { () -> Bool in
                guard _failSends > 0 else { return false }
                _failSends -= 1
                return true
            }
            if refuse { throw TransportError.connectionRefused }
            let body = (try? JSONSerialization.jsonObject(with: request.body ?? Data())) as? [String: Any] ?? [:]
            lock.withLock { _recording = true; chats[id]!.nonce = body["clientNonce"] as? String }
            let queued = onSend(self, id, body["text"] as? String ?? "", SendMode(rawValue: body["mode"] as? String ?? "queue") ?? .queue)
            lock.withLock { _recording = false; chats[id]!.nonce = nil }
            return ok(["queued": queued])
        case ("GET", "ducklings"):
            guard parts.count == 5, let detail = lock.withLock({ chats[id]!.ducklingDetails[parts[4]] }) else { return HTTPResponse(status: 404) }
            return ok(detail)
        case ("POST", "interrupt"):
            modify(id) { $0.status = "stopping" }
            return ok(["ok": true])
        default: return HTTPResponse(status: 404, body: Data(#"{"error":"not found"}"#.utf8))
        }
    }

    private func sessionJSON(_ c: Chat) -> [String: Any] {
        var j: [String: Any] = [
            "id": c.id, "cwd": "/tmp/work", "agent": c.agent, "title": "Chat \(c.id)", "model": "opus-5", "permissionMode": "default",
            "status": c.status, "createdAt": Self.iso(c.updatedAt), "updatedAt": Self.iso(c.updatedAt), "prunedThrough": 0,
            "background": ["count": c.background],
        ]
        if let d = c.ducklings { j["ducklings"] = d }
        if let t = c.lastTurnEndedAt { j["lastTurnEndedAt"] = Self.iso(t) }
        j["chatStatus"] = Self.chatStatus(of: c)
        return j
    }

    /// What the daemon would send beside a row in this status (the fake stands in for the daemon; the Mac only decodes it).
    private static func chatStatus(of c: Chat) -> [String: Any] {
        let helpers = (c.ducklings?["running"] as? Int ?? 0) > 0
        var j: [String: Any] = ["working": ["working", "stopping"].contains(c.status) || helpers, "recent": true]
        j["busy"] = j["working"]
        switch c.status {
        case "awaiting_approval", "awaiting_approval": j["needsYou"] = ["reason": "approval"]; j["busy"] = true
        case "awaiting_plan", "awaiting_plan": j["needsYou"] = ["reason": "plan"]; j["busy"] = true
        case "awaiting_answer", "awaiting_answer": j["needsYou"] = ["reason": "question"]; j["busy"] = true
        case "error": j["needsYou"] = ["reason": "failed"]
        default: break
        }
        return j
    }

    static func iso(_ d: Date) -> String { d.formatted(Date.ISO8601FormatStyle()) }
}
