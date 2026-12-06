import Foundation

// `GET /native/projects/<id>/tasks` (src/native/tasks-view.ts): the Tasks tool's lanes, the Ducks' strip and the summary line,
// all decided by the daemon. Decode-only: the Mac never sorts, filters or words any of it (`TasksPagePlan` only maps to rows).

public enum HostTasksState: String, Sendable, Equatable {
    case working, needsYou, idle
}

public struct HostTasksSteps: Decodable, Sendable, Equatable {
    public var done: Int
    public var total: Int
    public init(done: Int, total: Int) { self.done = done; self.total = total }
}

/// One Duck in the "Ducks right now" strip.
public struct HostTasksDuck: Decodable, Sendable, Equatable, Identifiable {
    public var sessionId: String
    public var name: String
    public var state: HostTasksState
    public var taskTitle: String?
    /// "now: editing relay/retry.ts", "waiting for your OK".
    public var nowLine: String?
    public var steps: HostTasksSteps?
    /// When it started this work, or last did anything (idle).
    public var since: Date
    public var id: String { sessionId }

    enum CodingKeys: String, CodingKey { case sessionId, name, state, taskTitle, nowLine, steps, since }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let sid = c.lenient(String.self, .sessionId), !sid.isEmpty else { throw NativeHostError.badResponse }
        sessionId = sid
        name = c.lenient(String.self, .name) ?? "Duck"
        state = c.lenient(String.self, .state).flatMap(HostTasksState.init(rawValue:)) ?? .idle
        taskTitle = c.lenient(String.self, .taskTitle)
        nowLine = c.lenient(String.self, .nowLine)
        steps = c.lenient(HostTasksSteps.self, .steps)
        since = Date(timeIntervalSince1970: (c.lenient(Double.self, .since) ?? 0) / 1000)
    }
}

/// The question or approval a needs-you card answers inline, through the existing Task answer path.
public struct HostTasksAsk: Decodable, Sendable, Equatable {
    public struct Option: Decodable, Sendable, Equatable, Identifiable {
        public var key: String
        public var label: String
        public var recommended: Bool
        public var id: String { key }
        enum CodingKeys: String, CodingKey { case key, label, recommended }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            label = c.lenient(String.self, .label) ?? ""
            key = c.lenient(String.self, .key) ?? label
            recommended = c.lenient(Bool.self, .recommended) ?? false
        }
        public init(key: String, label: String, recommended: Bool = false) { self.key = key; self.label = label; self.recommended = recommended }
    }

    public enum Kind: String, Sendable, Equatable { case question, approval }

    /// The Task the answer goes to.
    public var taskId: String
    public var requestId: String
    public var kind: Kind
    public var options: [Option]

    enum CodingKeys: String, CodingKey { case taskId, requestId, kind, options }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let task = c.lenient(String.self, .taskId), let request = c.lenient(String.self, .requestId),
              let kind = c.lenient(String.self, .kind).flatMap(Kind.init(rawValue:)) else { throw NativeHostError.badResponse }
        taskId = task; requestId = request; self.kind = kind
        options = (c.lenient([Failable<Option>].self, .options) ?? []).compactMap(\.value)
    }
    public init(taskId: String, requestId: String, kind: Kind, options: [Option] = []) {
        self.taskId = taskId; self.requestId = requestId; self.kind = kind; self.options = options
    }
}

public struct HostTasksPR: Decodable, Sendable, Equatable {
    public var number: Int
    public var url: String
    public var state: String
    public init(number: Int, url: String = "", state: String = "merged") { self.number = number; self.url = url; self.state = state }
}

public struct HostTasksItem: Decodable, Sendable, Equatable, Identifiable {
    public struct DuckRef: Decodable, Sendable, Equatable {
        public var sessionId: String
        public var name: String
    }

    public enum State: String, Sendable, Equatable { case needsYou, working, waiting, done }

    public var taskId: String
    public var title: String
    public var duck: DuckRef?
    public var state: State
    /// The words under the title.
    public var line: String
    public var at: Date
    public var ask: HostTasksAsk?
    public var pr: HostTasksPR?
    public var steps: HostTasksSteps?
    public var id: String { taskId }

    enum CodingKeys: String, CodingKey { case taskId, title, duck, state, line, at, ask, pr, steps }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .taskId), !id.isEmpty else { throw NativeHostError.badResponse }
        taskId = id
        title = c.lenient(String.self, .title) ?? ""
        duck = c.lenient(DuckRef.self, .duck)
        state = c.lenient(String.self, .state).flatMap(State.init(rawValue:)) ?? .working
        line = c.lenient(String.self, .line) ?? ""
        at = Date(timeIntervalSince1970: (c.lenient(Double.self, .at) ?? 0) / 1000)
        ask = c.lenient(HostTasksAsk.self, .ask)
        pr = c.lenient(HostTasksPR.self, .pr)
        steps = c.lenient(HostTasksSteps.self, .steps)
    }
    public init(taskId: String, title: String, duck: DuckRef? = nil, state: State, line: String, at: Date, ask: HostTasksAsk? = nil,
                pr: HostTasksPR? = nil, steps: HostTasksSteps? = nil) {
        self.taskId = taskId; self.title = title; self.duck = duck; self.state = state; self.line = line; self.at = at
        self.ask = ask; self.pr = pr; self.steps = steps
    }
}

public struct HostTasksView: Decodable, Sendable, Equatable {
    public struct Lanes: Decodable, Sendable, Equatable {
        public var needsYou: [HostTasksItem]
        public var working: [HostTasksItem]
        public var done: [HostTasksItem]
        enum CodingKeys: String, CodingKey { case needsYou, working, done }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            needsYou = (c.lenient([Failable<HostTasksItem>].self, .needsYou) ?? []).compactMap(\.value)
            working = (c.lenient([Failable<HostTasksItem>].self, .working) ?? []).compactMap(\.value)
            done = (c.lenient([Failable<HostTasksItem>].self, .done) ?? []).compactMap(\.value)
        }
        public init(needsYou: [HostTasksItem] = [], working: [HostTasksItem] = [], done: [HostTasksItem] = []) {
            self.needsYou = needsYou; self.working = working; self.done = done
        }
    }

    public var ducks: [HostTasksDuck]
    public var lanes: Lanes
    public var summary: String
    public var headline: String?

    enum CodingKeys: String, CodingKey { case tasksView, ducks, lanes, summary, headline }
    public init(from decoder: Decoder) throws {
        let outer = try decoder.container(keyedBy: CodingKeys.self)
        // The route answers `{ tasksView }`; the view itself decodes too.
        let c = (try? outer.nestedContainer(keyedBy: CodingKeys.self, forKey: .tasksView)) ?? outer
        ducks = (c.lenient([Failable<HostTasksDuck>].self, .ducks) ?? []).compactMap(\.value)
        lanes = c.lenient(Lanes.self, .lanes) ?? Lanes()
        summary = c.lenient(String.self, .summary) ?? ""
        headline = c.lenient(String.self, .headline)
    }
    public init(ducks: [HostTasksDuck] = [], lanes: Lanes = Lanes(), summary: String = "", headline: String? = nil) {
        self.ducks = ducks; self.lanes = lanes; self.summary = summary; self.headline = headline
    }
}

extension HostTasksDuck {
    public init(sessionId: String, name: String, state: HostTasksState, taskTitle: String? = nil, nowLine: String? = nil,
                steps: HostTasksSteps? = nil, since: Date) {
        self.sessionId = sessionId; self.name = name; self.state = state; self.taskTitle = taskTitle; self.nowLine = nowLine
        self.steps = steps; self.since = since
    }
}

extension NativeHostClient {
    /// A Pond's Tasks lanes. nil when the host is older than the route (404).
    public func tasksView(projectId: String) async throws -> HostTasksView? {
        do {
            let data = try await call(NativeRoutes.tasksView, projectId, timeout: 15)
            return try JSONDecoder.native(HostTasksView.self, data)
        } catch NativeHostError.http(404, _) { return nil }
    }
}
