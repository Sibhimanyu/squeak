import Foundation

// WorkState's views as the daemon serves them (src/native/work-state/types.ts, views.ts): `TaskView` and `DuckView` on a
// RoomTaskItem's `work`, on the Room and session streams' `work` frames, and in the stores. Decoded here and drawn by the
// surfaces; nothing on the Mac decides a Task's or a Duck's state. Every field the daemon may not send is optional (an older
// daemon sends none of this), and an enum word this app does not know decodes to `.unknown`, never an error.

public enum Work {
    /// A Duckling as the host's one tracker lists it.
    public struct Duckling: Sendable, Equatable, Decodable, Identifiable {
        public enum State: Sendable, Equatable { case running, done, failed, unknown }
        public var id: String
        public var name: String
        public var state: State

        public init(id: String, name: String, state: State) { self.id = id; self.name = name; self.state = state }

        private enum CodingKeys: String, CodingKey { case id, name, status }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = (try? c.decode(String.self, forKey: .name)) ?? ""
            switch try? c.decode(String.self, forKey: .status) {
            case "running"?: state = .running
            case "done"?: state = .done
            case "failed"?: state = .failed
            default: state = .unknown
            }
        }
    }

    /// What a Task or a Duck waits on a person for.
    public enum Need: Sendable, Equatable, Decodable {
        case question(requestId: String, text: String, options: [String], recommended: Int?)
        case approval(requestId: String, command: String, why: String)
        /// The three-failures rule: a need with no request behind it.
        case failures(reason: String, count: Int)
        case unknown

        private enum CodingKeys: String, CodingKey { case kind, requestId, text, options, recommended, command, why, reason, count }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            switch try? c.decode(String.self, forKey: .kind) {
            case "question"?:
                self = .question(
                    requestId: (try? c.decode(String.self, forKey: .requestId)) ?? "", text: (try? c.decode(String.self, forKey: .text)) ?? "",
                    options: ((try? c.decode([Failable<String>].self, forKey: .options)) ?? []).compactMap(\.value),
                    recommended: try? c.decode(Int.self, forKey: .recommended))
            case "approval"?:
                self = .approval(
                    requestId: (try? c.decode(String.self, forKey: .requestId)) ?? "", command: (try? c.decode(String.self, forKey: .command)) ?? "",
                    why: (try? c.decode(String.self, forKey: .why)) ?? "")
            case "failures"?:
                self = .failures(reason: (try? c.decode(String.self, forKey: .reason)) ?? "", count: (try? c.decode(Int.self, forKey: .count)) ?? 0)
            default:
                self = .unknown
            }
        }

        /// A question or an approval (a decision a person makes), not the three-failures rule.
        public var isDecision: Bool {
            switch self {
            case .question, .approval: true
            case .failures, .unknown: false
            }
        }
    }

    public struct Chip: Sendable, Equatable, Decodable {
        public enum Kind: Sendable, Equatable { case file, link, pr, note, unknown }
        public var kind: Kind
        public var label: String
        public var ref: String?

        public init(kind: Kind, label: String, ref: String? = nil) { self.kind = kind; self.label = label; self.ref = ref }

        private enum CodingKeys: String, CodingKey { case kind, label, ref }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            switch try? c.decode(String.self, forKey: .kind) {
            case "file"?: kind = .file
            case "link"?: kind = .link
            case "pr"?: kind = .pr
            case "note"?: kind = .note
            default: kind = .unknown
            }
            label = (try? c.decode(String.self, forKey: .label)) ?? ""
            ref = (try? c.decode(String.self, forKey: .ref)).flatMap { $0.isEmpty ? nil : $0 }
        }
    }

    /// What a finished Task says: one sentence, at most four bullets, chips.
    public struct Outcome: Sendable, Equatable, Decodable {
        public var sentence: String
        public var bullets: [String]
        public var chips: [Chip]

        public init(sentence: String, bullets: [String] = [], chips: [Chip] = []) {
            self.sentence = sentence; self.bullets = bullets; self.chips = chips
        }

        private enum CodingKeys: String, CodingKey { case sentence, bullets, chips }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            sentence = (try? c.decode(String.self, forKey: .sentence)) ?? ""
            bullets = Array(((try? c.decode([Failable<String>].self, forKey: .bullets)) ?? []).compactMap(\.value).prefix(4))
            chips = ((try? c.decode([Failable<Chip>].self, forKey: .chips)) ?? []).compactMap(\.value)
        }
    }

    /// How the work was routed: a new Duck or an existing one, when it last worked, and the decider's reason in words.
    public struct Routing: Sendable, Equatable, Decodable {
        public enum Duck: Sendable, Equatable { case new, existing, unknown }
        public enum By: Sendable, Equatable { case decider, person, unknown }
        public var duck: Duck
        public var duckId: String
        /// Milliseconds since 1970.
        public var lastWorkedAt: Int64?
        public var reason: String
        public var by: By
        public var legacy: Bool

        public init(duck: Duck, duckId: String = "", lastWorkedAt: Int64? = nil, reason: String = "", by: By = .decider, legacy: Bool = false) {
            self.duck = duck; self.duckId = duckId; self.lastWorkedAt = lastWorkedAt; self.reason = reason; self.by = by; self.legacy = legacy
        }

        private enum CodingKeys: String, CodingKey { case duck, duckId, lastWorkedAt, reason, by, legacy }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            switch try? c.decode(String.self, forKey: .duck) {
            case "new"?: duck = .new
            case "existing"?: duck = .existing
            default: duck = .unknown
            }
            duckId = (try? c.decode(String.self, forKey: .duckId)) ?? ""
            lastWorkedAt = WorkWire.ms(c, .lastWorkedAt)
            reason = (try? c.decode(String.self, forKey: .reason)) ?? ""
            switch try? c.decode(String.self, forKey: .by) {
            case "decider"?: by = .decider
            case "person"?: by = .person
            default: by = .unknown
            }
            legacy = (try? c.decode(Bool.self, forKey: .legacy)) ?? false
        }
    }

    /// A Task's state: one machine, decided by the daemon.
    public enum Status: Sendable, Equatable, Decodable {
        case queued
        case working(now: String?, ducklings: [Duckling])
        case needsYou(need: Need, ducklings: [Duckling])
        case done(Outcome)
        case failed(reason: String)
        case dropped
        case unknown

        private enum CodingKeys: String, CodingKey { case k, now, ducklings, need, outcome, reason }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            let ducklings = ((try? c.decode([Failable<Duckling>].self, forKey: .ducklings)) ?? []).compactMap(\.value)
            switch try? c.decode(String.self, forKey: .k) {
            case "queued"?: self = .queued
            case "working"?:
                self = .working(now: (try? c.decode(String.self, forKey: .now)).flatMap { $0.isEmpty ? nil : $0 }, ducklings: ducklings)
            case "needsYou"?:
                self = .needsYou(need: (try? c.decode(Need.self, forKey: .need)) ?? .unknown, ducklings: ducklings)
            case "done"?: self = .done((try? c.decode(Outcome.self, forKey: .outcome)) ?? Outcome(sentence: ""))
            case "failed"?: self = .failed(reason: (try? c.decode(String.self, forKey: .reason)) ?? "")
            case "dropped"?: self = .dropped
            default: self = .unknown
            }
        }

        /// Over: done, failed or dropped. A Task that waits on a person is never over.
        public var isOver: Bool {
            switch self {
            case .done, .failed, .dropped: true
            case .queued, .working, .needsYou, .unknown: false
            }
        }

        public var ducklings: [Duckling] {
            switch self {
            case .working(_, let d), .needsYou(_, let d): d
            default: []
            }
        }
    }

    /// Why a Task is held where it is.
    public struct Held: Sendable, Equatable, Decodable {
        public enum Plan: Sendable, Equatable { case proposed, approved, unknown }
        public var paused: Bool
        /// Who pressed Stop (name).
        public var stoppedBy: String?
        public var plan: Plan?

        public init(paused: Bool = false, stoppedBy: String? = nil, plan: Plan? = nil) { self.paused = paused; self.stoppedBy = stoppedBy; self.plan = plan }

        private struct Actor: Decodable { var id: String?; var name: String? }
        private enum CodingKeys: String, CodingKey { case paused, stopped, plan }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            paused = (try? c.decode(Bool.self, forKey: .paused)) ?? false
            stoppedBy = (try? c.decode(Actor.self, forKey: .stopped)).flatMap { $0.name ?? $0.id }
            switch try? c.decode(String.self, forKey: .plan) {
            case "proposed"?: plan = .proposed
            case "approved"?: plan = .approved
            case nil: plan = nil
            default: plan = .unknown
            }
        }
    }

    public struct PullRequest: Sendable, Equatable, Decodable {
        public enum State: Sendable, Equatable { case open, merged, closed, unknown }
        public var number: Int?
        public var url: String?
        public var title: String?
        public var state: State

        private enum CodingKeys: String, CodingKey { case number, url, title, state }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            number = try? c.decode(Int.self, forKey: .number)
            url = (try? c.decode(String.self, forKey: .url)).flatMap { $0.isEmpty ? nil : $0 }
            title = (try? c.decode(String.self, forKey: .title)).flatMap { $0.isEmpty ? nil : $0 }
            switch try? c.decode(String.self, forKey: .state) {
            case "open"?: state = .open
            case "merged"?: state = .merged
            case "closed"?: state = .closed
            default: state = .unknown
            }
        }
    }

    /// Where the work came from (`TurnOrigin.kind`).
    public enum Origin: String, Sendable, Equatable {
        case task, thread, mention, handoff, outside, auto, unknown
    }

    /// One Task as WorkState reads it.
    public struct TaskView: Sendable, Equatable, Decodable, Identifiable {
        public var id: String
        public var pond: String
        public var status: Status
        public var held: Held?
        public var routing: Routing?
        public var origin: Origin
        public var duckId: String?
        public var sessionId: String?
        public var pr: PullRequest?
        /// Grows with every change that is drawn; an older version never replaces a newer one.
        public var version: Int
        public var changedAt: Int64

        public init(
            id: String, pond: String, status: Status, held: Held? = nil, routing: Routing? = nil, origin: Origin = .task,
            duckId: String? = nil, sessionId: String? = nil, pr: PullRequest? = nil, version: Int = 1, changedAt: Int64 = 0
        ) {
            self.id = id; self.pond = pond; self.status = status; self.held = held; self.routing = routing; self.origin = origin
            self.duckId = duckId; self.sessionId = sessionId; self.pr = pr; self.version = version; self.changedAt = changedAt
        }

        private enum CodingKeys: String, CodingKey { case id, pond, status, held, routing, origin, duckId, sessionId, pr, version, changedAt }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            pond = (try? c.decode(String.self, forKey: .pond)) ?? ""
            status = (try? c.decode(Status.self, forKey: .status)) ?? .unknown
            held = try? c.decode(Held.self, forKey: .held)
            routing = try? c.decode(Routing.self, forKey: .routing)
            origin = (try? c.decode(String.self, forKey: .origin)).flatMap(Origin.init(rawValue:)) ?? .unknown
            duckId = (try? c.decode(String.self, forKey: .duckId)).flatMap { $0.isEmpty ? nil : $0 }
            sessionId = (try? c.decode(String.self, forKey: .sessionId)).flatMap { $0.isEmpty ? nil : $0 }
            pr = try? c.decode(PullRequest.self, forKey: .pr)
            version = (try? c.decode(Int.self, forKey: .version)) ?? 0
            changedAt = WorkWire.ms(c, .changedAt) ?? 0
        }
    }

    /// One Duck as WorkState reads it: the one working rule (an open turn or a running Duckling, whatever the origin).
    public struct DuckView: Sendable, Equatable, Decodable, Identifiable {
        public var id: String
        public var pond: String
        public var sessionId: String
        public var working: Bool
        public var now: String?
        public var ducklings: [Duckling]
        public var need: Need?
        public var taskId: String?
        public var version: Int
        public var changedAt: Int64

        public init(
            id: String, pond: String = "", sessionId: String = "", working: Bool = false, now: String? = nil, ducklings: [Duckling] = [],
            need: Need? = nil, taskId: String? = nil, version: Int = 1, changedAt: Int64 = 0
        ) {
            self.id = id; self.pond = pond; self.sessionId = sessionId; self.working = working; self.now = now; self.ducklings = ducklings
            self.need = need; self.taskId = taskId; self.version = version; self.changedAt = changedAt
        }

        private enum CodingKeys: String, CodingKey { case id, pond, sessionId, working, now, ducklings, need, taskId, version, changedAt }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            pond = (try? c.decode(String.self, forKey: .pond)) ?? ""
            sessionId = (try? c.decode(String.self, forKey: .sessionId)) ?? ""
            working = (try? c.decode(Bool.self, forKey: .working)) ?? false
            now = (try? c.decode(String.self, forKey: .now)).flatMap { $0.isEmpty ? nil : $0 }
            ducklings = ((try? c.decode([Failable<Duckling>].self, forKey: .ducklings)) ?? []).compactMap(\.value)
            need = try? c.decode(Need.self, forKey: .need)
            taskId = (try? c.decode(String.self, forKey: .taskId)).flatMap { $0.isEmpty ? nil : $0 }
            version = (try? c.decode(Int.self, forKey: .version)) ?? 0
            changedAt = WorkWire.ms(c, .changedAt) ?? 0
        }
    }

    /// A `work` frame on the Room or session stream: `{ kind, id, view }`. A kind or view this app cannot read is no frame.
    public enum Frame: Sendable, Equatable {
        case task(TaskView)
        case duck(DuckView)

        private enum CodingKeys: String, CodingKey { case kind, id, view }
        public static func decode(_ data: Data) -> Frame? {
            struct Raw: Decodable {
                var kind: String
                var view: JSONValue
            }
            guard let raw = try? JSONDecoder().decode(Raw.self, from: data), let bytes = try? JSONEncoder().encode(raw.view) else { return nil }
            switch raw.kind {
            case "task": return (try? JSONDecoder().decode(TaskView.self, from: bytes)).map(Frame.task)
            case "duck": return (try? JSONDecoder().decode(DuckView.self, from: bytes)).map(Frame.duck)
            default: return nil
            }
        }
    }
}

/// The card fields the daemon adds beside the old ones (`WorkCard.routing`, `now`, `ducklings`, `need`, `outcomeView`): small,
/// all optional, read straight off the card by `WorkCard`.
public enum WorkCardExtras {
    public struct Routing: Sendable, Equatable, Decodable {
        public enum Duck: Sendable, Equatable { case new, existing, unknown }
        public var duck: Duck
        public var lastWorkedAt: Int64?
        public var reason: String
        /// The option a person picked on the card's question (`you chose "..."`).
        public var chose: String?

        public init(duck: Duck, lastWorkedAt: Int64? = nil, reason: String = "", chose: String? = nil) {
            self.duck = duck; self.lastWorkedAt = lastWorkedAt; self.reason = reason; self.chose = chose
        }

        private enum CodingKeys: String, CodingKey { case duck, lastWorkedAt, reason, chose }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            switch try? c.decode(String.self, forKey: .duck) {
            case "new"?: duck = .new
            case "existing"?: duck = .existing
            default: duck = .unknown
            }
            lastWorkedAt = WorkWire.ms(c, .lastWorkedAt)
            reason = (try? c.decode(String.self, forKey: .reason)) ?? ""
            chose = (try? c.decode(String.self, forKey: .chose)).flatMap { $0.isEmpty ? nil : $0 }
        }
    }

    /// The step the Duck is on: a verb and the file path or command it names (`reading` + `lib/fees.ts`).
    public struct Now: Sendable, Equatable, Decodable {
        public var verb: String
        public var code: String?
        public init(verb: String, code: String? = nil) { self.verb = verb; self.code = code }

        private enum CodingKeys: String, CodingKey { case verb, code }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            verb = try c.decode(String.self, forKey: .verb)
            code = (try? c.decode(String.self, forKey: .code)).flatMap { $0.isEmpty ? nil : $0 }
        }
    }

    public struct Duckling: Sendable, Equatable, Decodable {
        public var name: String
        public var state: Work.Duckling.State
        public init(name: String, state: Work.Duckling.State) { self.name = name; self.state = state }

        private enum CodingKeys: String, CodingKey { case name, state }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = (try? c.decode(String.self, forKey: .name)) ?? ""
            switch try? c.decode(String.self, forKey: .state) {
            case "running"?: state = .running
            case "done"?: state = .done
            case "failed"?: state = .failed
            default: state = .unknown
            }
        }
    }

    public struct Chip: Sendable, Equatable, Decodable {
        public enum Kind: Sendable, Equatable { case report, file, pr, steps, unknown }
        public var kind: Kind
        public var label: String
        public var target: String
        public init(kind: Kind, label: String, target: String = "") { self.kind = kind; self.label = label; self.target = target }

        private enum CodingKeys: String, CodingKey { case kind, label, target }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            switch try? c.decode(String.self, forKey: .kind) {
            case "report"?: kind = .report
            case "file"?: kind = .file
            case "pr"?: kind = .pr
            case "steps"?: kind = .steps
            default: kind = .unknown
            }
            label = (try? c.decode(String.self, forKey: .label)) ?? ""
            target = (try? c.decode(String.self, forKey: .target)) ?? ""
        }
    }

    public struct Outcome: Sendable, Equatable, Decodable {
        public var sentence: String
        public var bullets: [String]
        public var chips: [Chip]
        public init(sentence: String, bullets: [String] = [], chips: [Chip] = []) { self.sentence = sentence; self.bullets = bullets; self.chips = chips }

        private enum CodingKeys: String, CodingKey { case sentence, bullets, chips }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            sentence = (try? c.decode(String.self, forKey: .sentence)) ?? ""
            bullets = Array(((try? c.decode([Failable<String>].self, forKey: .bullets)) ?? []).compactMap(\.value).prefix(4))
            chips = ((try? c.decode([Failable<Chip>].self, forKey: .chips)) ?? []).compactMap(\.value)
        }
    }
}

/// A JSON value kept as it came, so a frame's `view` can be decoded by the type its `kind` names.
enum JSONValue: Codable, Sendable, Equatable {
    case null, bool(Bool), number(Double), string(String), array([JSONValue]), object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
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
}
