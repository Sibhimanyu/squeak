import Foundation

// Room v3, the work card: a Task a Duck holds, as the daemon computed it (`RoomTask.card`). The Mac only draws it. Decoding is
// lenient: an unknown status degrades to Waiting, an unknown moment to no moment, an unknown decision kind to `.other`, so one
// strange field never fails the page. `version` grows with every change; `RoomFeed` keeps the newest.

public enum WorkCardStatus: String, Sendable, Equatable {
    case working, waiting, asking, done, failed
}

public struct WorkPerson: Sendable, Equatable, Decodable {
    public enum Kind: String, Sendable, Equatable { case person, duck }
    public var kind: Kind
    public var id: String
    public var name: String
    public init(kind: Kind, id: String, name: String) { self.kind = kind; self.id = id; self.name = name }
    private enum CodingKeys: String, CodingKey { case kind, id, name }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(Kind.init(rawValue:)) ?? .person
        id = (try? c.decode(String.self, forKey: .id)) ?? ""
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
    }
}

public struct WorkDuck: Sendable, Equatable, Decodable {
    public var duckId: String
    public var name: String
    public var sessionId: String
    /// What the Duck's colour is drawn from (`duck.colourSeed`, additive: nil from a daemon without it).
    public var colourSeed: String?
    public init(duckId: String, name: String, sessionId: String, colourSeed: String? = nil) {
        self.duckId = duckId; self.name = name; self.sessionId = sessionId; self.colourSeed = colourSeed
    }
}

public struct WorkFile: Sendable, Equatable, Decodable {
    /// A file NAME (not a path).
    public var path: String
    public var edited: Bool
    /// Lines git counted for the file against the Stream's target; nil when the daemon had no count (never drawn as 0).
    public var added: Int?
    public var removed: Int?
    public init(path: String, edited: Bool, added: Int? = nil, removed: Int? = nil) {
        self.path = path; self.edited = edited; self.added = added; self.removed = removed
    }
    private enum CodingKeys: String, CodingKey { case path, edited, added, removed }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        path = try c.decode(String.self, forKey: .path)
        edited = (try? c.decode(Bool.self, forKey: .edited)) ?? false
        // Both or neither: half a count would read as a guess.
        let a = (try? c.decode(Int.self, forKey: .added)).flatMap { $0 >= 0 ? $0 : nil }
        let r = (try? c.decode(Int.self, forKey: .removed)).flatMap { $0 >= 0 ? $0 : nil }
        if let a, let r { added = a; removed = r } else { added = nil; removed = nil }
    }
}

public struct WorkDecision: Sendable, Equatable, Decodable {
    public enum Kind: String, Sendable, Equatable { case answer, allow, deny, ship, changes, retry, other }
    public struct By: Sendable, Equatable, Decodable {
        public var id: String
        public var name: String
        public init(id: String, name: String) { self.id = id; self.name = name }
    }
    public var kind: Kind
    /// The option chosen, the typed words, the command, or "Merge".
    public var choice: String
    public var by: By
    public var at: Int64
    public init(kind: Kind, choice: String = "", by: By, at: Int64) { self.kind = kind; self.choice = choice; self.by = by; self.at = at }
    private enum CodingKeys: String, CodingKey { case kind, choice, by, at }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(Kind.init(rawValue:)) ?? .other
        choice = (try? c.decode(String.self, forKey: .choice)) ?? ""
        by = (try? c.decode(By.self, forKey: .by)) ?? By(id: "", name: "")
        at = WorkWire.ms(c, .at) ?? 0
    }
}

/// A canvas, screenshot or design a Duck made on a Task (`moment.result.artifacts`, additive: absent is none). `openPath` is what the
/// existing artifact tab opens (`AppModel.openCanvas(pond:path:)`); the card never draws the artifact itself.
public struct WorkArtifact: Sendable, Equatable, Decodable, Identifiable {
    public enum Kind: String, Sendable, Equatable { case canvas, screenshot, design }
    /// The Lucide icon a chip without a picture shows.
    public var iconName: String {
        switch kind {
        case .canvas: "layoutDashboard"
        case .screenshot: "image"
        case .design: "penTool"
        }
    }
    public var id: String
    public var kind: Kind
    public var title: String
    /// A small picture: a `data:image/jpeg;base64,...` URI the daemon made (or a web URL); nil draws the kind's icon.
    public var thumb: String?
    public var openPath: String

    public init(id: String, kind: Kind, title: String, thumb: String? = nil, openPath: String) {
        self.id = id; self.kind = kind; self.title = title; self.thumb = thumb; self.openPath = openPath
    }

    private enum CodingKeys: String, CodingKey { case id, kind, title, thumb, openPath }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        guard let k = (try? c.decode(String.self, forKey: .kind)).flatMap(Kind.init(rawValue:)) else {
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "artifact kind")
        }
        kind = k
        // A Member's card carries no path (it is a file on the owner's Mac): the artifact still decodes, and opening it does nothing.
        openPath = (try? c.decode(String.self, forKey: .openPath)) ?? ""
        title = (try? c.decode(String.self, forKey: .title)).flatMap { $0.isEmpty ? nil : $0 } ?? ""
        thumb = (try? c.decode(String.self, forKey: .thumb)).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The bytes of a `data:` thumbnail (base64 only); nil for a web URL, anything else, or a payload that is not base64.
    public var thumbData: Data? {
        guard let t = thumb, t.hasPrefix("data:image/"), let comma = t.firstIndex(of: ",") else { return nil }
        let header = t[t.startIndex..<comma]
        guard header.hasSuffix(";base64") else { return nil }
        return Data(base64Encoded: String(t[t.index(after: comma)...]))
    }

    /// The chip's words: its title, else the kind.
    public var label: String { title.isEmpty ? kind.rawValue.capitalized : title }
}

public enum WorkMoment: Sendable, Equatable, Decodable {
    public struct PR: Sendable, Equatable {
        public enum State: String, Sendable, Equatable { case open, merged, closed }
        public var number: Int
        /// May be empty: Open is then hidden.
        public var url: String
        public var state: State
    }
    public struct Diffstat: Sendable, Equatable { public var files: Int; public var added: Int; public var removed: Int }
    public struct Tests: Sendable, Equatable { public var passed: Int; public var failed: Int; public var label: String }
    public struct Release: Sendable, Equatable { public var version: String; public var url: String }

    case question(requestId: String, text: String, options: [String], freeText: Bool, answered: WorkDecision?)
    case approval(requestId: String, text: String, command: String?, answered: WorkDecision?)
    case result(pr: PR?, diffstat: Diffstat?, tests: Tests?, release: Release?, summary: String?, shipped: WorkDecision?)
    case failure(title: String, detail: String, log: String?, retryFrom: String?)

    private enum CodingKeys: String, CodingKey {
        case kind, requestId, text, options, freeText, answered, command, pr, diffstat, tests, release, summary, shipped, title, detail, log, retryFrom
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "question":
            self = .question(
                requestId: try c.decode(String.self, forKey: .requestId), text: (try? c.decode(String.self, forKey: .text)) ?? "",
                options: ((try? c.decode([WorkWire.Lenient<String>].self, forKey: .options)) ?? []).compactMap(\.value),
                freeText: (try? c.decode(Bool.self, forKey: .freeText)) ?? false, answered: try? c.decode(WorkDecision.self, forKey: .answered))
        case "approval":
            self = .approval(
                requestId: try c.decode(String.self, forKey: .requestId), text: (try? c.decode(String.self, forKey: .text)) ?? "",
                command: (try? c.decode(String.self, forKey: .command)).flatMap { $0.isEmpty ? nil : $0 },
                answered: try? c.decode(WorkDecision.self, forKey: .answered))
        case "result":
            let pr = (try? c.decode(WorkWire.PRWire.self, forKey: .pr)).map { PR(number: $0.number, url: $0.url, state: $0.state) }
            let stat = (try? c.decode(WorkWire.StatWire.self, forKey: .diffstat)).map { Diffstat(files: $0.files, added: $0.added, removed: $0.removed) }
            let tests = (try? c.decode(WorkWire.TestsWire.self, forKey: .tests)).map { Tests(passed: $0.passed, failed: $0.failed, label: $0.label) }
            let release = (try? c.decode(WorkWire.ReleaseWire.self, forKey: .release)).map { Release(version: $0.version, url: $0.url) }
            self = .result(
                pr: pr, diffstat: stat, tests: tests, release: release,
                summary: (try? c.decode(String.self, forKey: .summary)).flatMap { $0.isEmpty ? nil : $0 },
                shipped: try? c.decode(WorkDecision.self, forKey: .shipped))
        case "failure":
            self = .failure(
                title: (try? c.decode(String.self, forKey: .title)) ?? "", detail: (try? c.decode(String.self, forKey: .detail)) ?? "",
                log: (try? c.decode(String.self, forKey: .log)).flatMap { $0.isEmpty ? nil : $0 },
                retryFrom: (try? c.decode(String.self, forKey: .retryFrom)).flatMap { $0.isEmpty ? nil : $0 })
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "moment kind")
        }
    }

    /// Waiting on a person right now: an unanswered question or approval.
    public var isAsking: Bool {
        switch self {
        case .question(_, _, _, _, let a), .approval(_, _, _, let a): a == nil
        case .result, .failure: false
        }
    }
}

enum WorkWire {
    struct Lenient<T: Decodable>: Decodable {
        let value: T?
        init(from decoder: Decoder) throws { value = try? T(from: decoder) }
    }
    struct PRWire: Decodable {
        var number: Int; var url: String; var state: WorkMoment.PR.State
        enum CodingKeys: String, CodingKey { case number, url, state }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            number = try c.decode(Int.self, forKey: .number)
            url = (try? c.decode(String.self, forKey: .url)) ?? ""
            state = (try? c.decode(String.self, forKey: .state)).flatMap(WorkMoment.PR.State.init(rawValue:)) ?? .open
        }
    }
    struct StatWire: Decodable {
        var files: Int; var added: Int; var removed: Int
        enum CodingKeys: String, CodingKey { case files, added, removed }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            files = (try? c.decode(Int.self, forKey: .files)) ?? 0
            added = (try? c.decode(Int.self, forKey: .added)) ?? 0
            removed = (try? c.decode(Int.self, forKey: .removed)) ?? 0
        }
    }
    struct TestsWire: Decodable {
        var passed: Int; var failed: Int; var label: String
        enum CodingKeys: String, CodingKey { case passed, failed, label }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            passed = (try? c.decode(Int.self, forKey: .passed)) ?? 0
            failed = (try? c.decode(Int.self, forKey: .failed)) ?? 0
            label = (try? c.decode(String.self, forKey: .label)) ?? ""
        }
    }
    struct ReleaseWire: Decodable {
        var version: String; var url: String
        enum CodingKeys: String, CodingKey { case version, url }
        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            version = try c.decode(String.self, forKey: .version)
            url = (try? c.decode(String.self, forKey: .url)) ?? ""
        }
    }

    /// A millisecond stamp that may arrive as an integer or a float.
    static func ms<K: CodingKey>(_ c: KeyedDecodingContainer<K>, _ key: K) -> Int64? {
        if let n = try? c.decode(Int64.self, forKey: key) { return n }
        if let d = try? c.decode(Double.self, forKey: key) { return Int64(d) }
        return nil
    }
}

/// A split parent's sub-Task (`WorkCard.children`, additive: absent is none). It has no card or Room row of its own: the parent's
/// card draws it as one line, and a press on that line zooms its Duck's chat.
public struct WorkChild: Sendable, Equatable, Decodable, Identifiable {
    public var id: String { taskId }
    public var taskId: String
    public var title: String
    /// Absent until a Duck holds the sub-Task: such a child shows but cannot be zoomed.
    public var duck: WorkDuck?
    public var status: WorkCardStatus
    public var currentStep: String?
    public var outcome: String?
    public var stepCount: Int

    public init(
        taskId: String, title: String, duck: WorkDuck?, status: WorkCardStatus, currentStep: String? = nil, outcome: String? = nil, stepCount: Int = 0
    ) {
        self.taskId = taskId; self.title = title; self.duck = duck; self.status = status
        self.currentStep = currentStep; self.outcome = outcome; self.stepCount = stepCount
    }

    private enum CodingKeys: String, CodingKey { case taskId, title, duck, status, currentStep, outcome, stepCount }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        taskId = try c.decode(String.self, forKey: .taskId)
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        duck = try? c.decode(WorkDuck.self, forKey: .duck)
        status = (try? c.decode(String.self, forKey: .status)).flatMap(WorkCardStatus.init(rawValue:)) ?? .waiting
        currentStep = (try? c.decode(String.self, forKey: .currentStep)).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        outcome = (try? c.decode(String.self, forKey: .outcome)).flatMap { $0.isEmpty ? nil : $0 }
        stepCount = max(0, (try? c.decode(Int.self, forKey: .stepCount)) ?? 0)
    }
}

public struct WorkCard: Sendable, Equatable, Decodable, Identifiable {
    /// The Task's id, stable forever.
    public var id: String
    /// The Room post this card grew from: the card takes that post's place.
    public var postId: String
    public var title: String
    public var askedBy: WorkPerson
    public var duck: WorkDuck
    public var status: WorkCardStatus
    public var stepCount: Int
    public var currentStep: String?
    public var files: [WorkFile]
    public var startedAt: Int64
    public var endedAt: Int64?
    public var moment: WorkMoment?
    public var decisions: [WorkDecision]
    public var outcome: String?
    public var version: Int
    /// What the Duck made, from the result moment (empty otherwise, and from a host that does not send it).
    public var artifacts: [WorkArtifact]
    /// A split parent's sub-Tasks, in order (empty for a Task that did not split).
    public var children: [WorkChild]
    /// The child Task the open question or approval belongs to (`moment.taskId`); nil: the card's own Task.
    public var momentTaskId: String?
    /// The daemon's verdict that the card is settled (an outcome and nothing left to decide); nil from a daemon that does not send it.
    public var settled: Bool?
    /// Phase B1: the settled card's words as a chat message (the first sentence of the result); nil from a daemon that does not
    /// send it or when the Task left no words.
    public var outcomeText: String?
    /// Phase B1: how long the Task took (ms), sent only when known and above zero.
    public var durationMs: Int64?
    /// WorkState's additions (all optional: a daemon without WorkState sends none): how the work was routed, the step the Duck is on, its
    /// Ducklings, what it waits on a person for, and what a finished Task says.
    public var routing: WorkCardExtras.Routing?
    public var now: WorkCardExtras.Now?
    public var ducklings: [WorkCardExtras.Duckling]
    public var ducklingsDone: Int?
    public var ducklingsTotal: Int?
    public var need: Work.Need?
    public var outcomeView: WorkCardExtras.Outcome?
    /// The daemon's one list of this Task's buttons (the same list its feed item carries). nil from a daemon that sends none: the
    /// presentation then uses `LegacyTaskActions`.
    public var actions: [TaskActionItem]?

    /// The Task a press on this card's moment acts on: the child it belongs to, else the card's own.
    public var actTaskId: String { momentTaskId ?? id }

    public init(
        id: String, postId: String, title: String, askedBy: WorkPerson, duck: WorkDuck, status: WorkCardStatus, stepCount: Int = 0,
        currentStep: String? = nil, files: [WorkFile] = [], startedAt: Int64 = 0, endedAt: Int64? = nil, moment: WorkMoment? = nil,
        decisions: [WorkDecision] = [], outcome: String? = nil, version: Int = 1, artifacts: [WorkArtifact] = [],
        children: [WorkChild] = [], momentTaskId: String? = nil, settled: Bool? = nil,
        outcomeText: String? = nil, durationMs: Int64? = nil, routing: WorkCardExtras.Routing? = nil, now: WorkCardExtras.Now? = nil,
        ducklings: [WorkCardExtras.Duckling] = [], ducklingsDone: Int? = nil, ducklingsTotal: Int? = nil, need: Work.Need? = nil,
        outcomeView: WorkCardExtras.Outcome? = nil, actions: [TaskActionItem]? = nil
    ) {
        self.actions = actions
        self.routing = routing; self.now = now; self.ducklings = ducklings; self.ducklingsDone = ducklingsDone
        self.ducklingsTotal = ducklingsTotal; self.need = need; self.outcomeView = outcomeView
        self.outcomeText = outcomeText; self.durationMs = durationMs
        self.children = children; self.momentTaskId = momentTaskId; self.settled = settled
        self.id = id; self.postId = postId; self.title = title; self.askedBy = askedBy; self.duck = duck; self.status = status
        self.stepCount = stepCount; self.currentStep = currentStep; self.files = files; self.startedAt = startedAt; self.endedAt = endedAt
        self.moment = moment; self.decisions = decisions; self.outcome = outcome; self.version = version; self.artifacts = artifacts
    }

    private enum CodingKeys: String, CodingKey {
        case id, postId, title, askedBy, duck, status, stepCount, currentStep, files, startedAt, endedAt, moment, decisions, outcome, version, children, settled, outcomeText, durationMs
        case routing, now, ducklings, ducklingsDone, ducklingsTotal, need, outcomeView, actions
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        postId = try c.decode(String.self, forKey: .postId)
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        askedBy = (try? c.decode(WorkPerson.self, forKey: .askedBy)) ?? WorkPerson(kind: .person, id: "", name: "")
        duck = try c.decode(WorkDuck.self, forKey: .duck)
        status = (try? c.decode(String.self, forKey: .status)).flatMap(WorkCardStatus.init(rawValue:)) ?? .waiting
        stepCount = max(0, (try? c.decode(Int.self, forKey: .stepCount)) ?? 0)
        currentStep = (try? c.decode(String.self, forKey: .currentStep)).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        files = ((try? c.decode([WorkWire.Lenient<WorkFile>].self, forKey: .files)) ?? []).compactMap(\.value)
        startedAt = WorkWire.ms(c, .startedAt) ?? 0
        endedAt = WorkWire.ms(c, .endedAt)
        moment = try? c.decode(WorkMoment.self, forKey: .moment)
        decisions = ((try? c.decode([WorkWire.Lenient<WorkDecision>].self, forKey: .decisions)) ?? []).compactMap(\.value)
        outcome = (try? c.decode(String.self, forKey: .outcome)).flatMap { $0.isEmpty ? nil : $0 }
        version = (try? c.decode(Int.self, forKey: .version)) ?? 0
        settled = try? c.decode(Bool.self, forKey: .settled)
        outcomeText = (try? c.decode(String.self, forKey: .outcomeText)).flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 }
        durationMs = WorkWire.ms(c, .durationMs).flatMap { $0 > 0 ? $0 : nil }
        children = ((try? c.decode([WorkWire.Lenient<WorkChild>].self, forKey: .children)) ?? []).compactMap(\.value)
        routing = try? c.decode(WorkCardExtras.Routing.self, forKey: .routing)
        now = try? c.decode(WorkCardExtras.Now.self, forKey: .now)
        ducklings = ((try? c.decode([WorkWire.Lenient<WorkCardExtras.Duckling>].self, forKey: .ducklings)) ?? []).compactMap(\.value)
        ducklingsDone = try? c.decode(Int.self, forKey: .ducklingsDone)
        ducklingsTotal = try? c.decode(Int.self, forKey: .ducklingsTotal)
        need = try? c.decode(Work.Need.self, forKey: .need)
        outcomeView = try? c.decode(WorkCardExtras.Outcome.self, forKey: .outcomeView)
        actions = TaskActionItem.decodeList(c, .actions)
        // `moment.taskId` of a question or approval: read apart from the moment so its cases stay as they were.
        if let m = try? c.nestedContainer(keyedBy: ArtifactKeys.self, forKey: .moment) {
            momentTaskId = (try? m.decode(String.self, forKey: .taskId)).flatMap { $0.isEmpty ? nil : $0 }
        } else {
            momentTaskId = nil
        }
        // `moment.artifacts` of a result: read apart from the moment so its cases stay as they were; each bad entry is skipped.
        if case .result? = moment, let m = try? c.nestedContainer(keyedBy: ArtifactKeys.self, forKey: .moment) {
            artifacts = ((try? m.decode([WorkWire.Lenient<WorkArtifact>].self, forKey: .artifacts)) ?? []).compactMap(\.value)
        } else {
            artifacts = []
        }
    }

    private enum ArtifactKeys: String, CodingKey { case artifacts, taskId }
}

extension WorkCard {
    /// This card as the zoom enters a child's Duck chat: the card keeps its id (the zoom grows out of this card's row), the Duck is the child's.
    /// Nil when no Duck holds the child yet (nothing to zoom into).
    public func zooming(into child: WorkChild) -> WorkCard? {
        guard let duck = child.duck else { return nil }
        var c = self
        c.duck = duck
        return c
    }

    /// The Task an action is sent to: an answer, Allow or Deny goes to the child Task the open moment belongs to; Ship, Retry and the
    /// rest to the card's own Task.
    public func target(for action: RoomTaskAction) -> String {
        switch action {
        case .answer, .allowRequest, .denyRequest: actTaskId
        default: id
        }
    }
}
