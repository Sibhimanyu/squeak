import Foundation

// Spec 22 (docs/specs/22-start-a-duck.md): the daemon answers "may this person start a Duck in this Pond, which Mac runs it,
// where, and if not why" (`start` on each Pond of GET /native/ponds). The Mac decides none of it: `PondStartDoor` turns that
// answer into the page to open, or the refusal to show, and every way of starting a Duck goes through it.

/// The daemon's start answer for one Pond, as `GET /native/ponds` carries it (`src/native/chat-starter.ts`).
public struct PondStartAnswer: Sendable, Equatable, Decodable {
    /// Which Mac runs the Duck: this one, or the Owner's (a signed request).
    public enum RunsOn: String, Sendable, Equatable { case here, owner }
    public struct Refusal: Sendable, Equatable, Decodable {
        public var reason: String
        public var sentence: String
        public init(reason: String, sentence: String) { self.reason = reason; self.sentence = sentence }
    }
    /// What a Duck started here uses when the person has not chosen: nil when the daemon names none.
    public struct Defaults: Sendable, Equatable, Decodable {
        public var agent: String
        public var model: String
        /// The setup the Pond last started a Duck with (preset, Custom or Codex): the daemon works the default out, the Mac draws it.
        public var setup: RememberedSetup?
        public init(agent: String, model: String, setup: RememberedSetup? = nil) { self.agent = agent; self.model = model; self.setup = setup }
        enum CodingKeys: String, CodingKey { case agent, model, setup }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            agent = try c.decode(String.self, forKey: .agent)
            model = try c.decode(String.self, forKey: .model)
            setup = try? c.decodeIfPresent(RememberedSetup.self, forKey: .setup)
        }
    }

    public var may: Bool
    public var runsOn: RunsOn?
    /// `pond`: Pond-wide, in the Pond's folder; the only place the daemon names today. Nil when it refuses.
    public var scope: String?
    public var refusal: Refusal?
    public var defaults: Defaults?

    public init(may: Bool, runsOn: RunsOn? = nil, scope: String? = nil, refusal: Refusal? = nil, defaults: Defaults? = nil) {
        self.may = may; self.runsOn = runsOn; self.scope = scope; self.refusal = refusal; self.defaults = defaults
    }

    enum CodingKeys: String, CodingKey { case may, runsOn, scope = "where", refusal, defaults }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        may = c.lenient(Bool.self, .may) ?? false
        runsOn = c.lenient(String.self, .runsOn).flatMap(RunsOn.init(rawValue:))
        scope = c.lenient(String.self, .scope)
        refusal = c.lenient(Refusal.self, .refusal)
        defaults = c.lenient(Defaults.self, .defaults)
    }

    /// True when the Duck runs here: `start.may && runsOn == here`, the daemon\u{2019}s own answer, read nowhere else.
    public var startsHere: Bool { may && runsOn == .here }
}

/// A step after the Duck started that did not finish (`{ step, sentence }`). The start still succeeded: nothing says "couldn't start".
public struct PondStartWarning: Sendable, Equatable, Decodable {
    public var step: String
    public var sentence: String
}

/// What a start answers: the Duck, and a warning when a later step failed (a 201 either way).
public struct PondStartResult: Sendable, Equatable {
    public var thread: PondThread?
    public var warning: PondStartWarning?
}

/// The one front door for starting a Duck. Pure: it names the page and the refusal; the app opens or shows them.
public enum PondStartDoor {
    /// What a press of any start control becomes. `page` and `context` are what New duck opens with (always for the Pond that
    /// was asked about, never a redirect to another); `refusal` is the daemon's sentence when it said no.
    public struct Opening: Equatable, Sendable {
        public var page: NewPage
        public var context: PondThreadContext
        public var refusal: String?
        public var may: Bool { refusal == nil }
    }

    /// What the app knows of the Pond besides the daemon's answer. Identity is the project id (the directory key), never the name.
    public struct Subject: Sendable {
        public var pond: PondSummary?
        public var projectId: String?
        public var name: String
        public var isPlainFolder: Bool
        public var hasMain: Bool
        /// Ducks own their branch (`ducksOwnBranch`): a new Duck starts Pond-wide, whatever the Pond's kind.
        public var ducksMode: Bool
        public init(pond: PondSummary?, projectId: String?, name: String, isPlainFolder: Bool, hasMain: Bool, ducksMode: Bool = false) {
            self.pond = pond; self.projectId = projectId; self.name = name; self.isPlainFolder = isPlainFolder; self.hasMain = hasMain
            self.ducksMode = ducksMode
        }
    }

    /// `stream`: a Stream only when the caller named one (a Stream's own "+"); otherwise the Duck starts Pond-wide.
    public static func open(_ subject: Subject, stream: String? = nil) -> Opening {
        // No `start` on the row (a pending join, a project with no Pond record): the daemon has not said yes, so there is no
        // control to press; a press that reaches here is refused, never answered with an invented start.
        let answer = subject.pond?.start ?? PondStartAnswer(may: false)
        let pond = subject.pond
        let id = pond?.id ?? subject.projectId ?? ""
        let name = pond?.name ?? subject.name
        let refusal = answer.may ? nil : (answer.refusal?.sentence ?? "Squeak can\u{2019}t start a duck in this Pond.")
        let projectId = subject.projectId ?? pond?.projectId
        if answer.may, answer.runsOn == .owner {
            // The Owner's Mac makes the Duck (a signed request): nothing to name on this Mac.
            var c = PondThreadContext(pondId: id, pondName: name, projectId: projectId ?? "", choice: .new, showsPicker: false)
            c.ownerMac = pond.flatMap(PondSharing.sharerName) ?? ""
            c.runsOnOwner = true
            c.canRunHere = false
            c.defaults = answer.defaults
            return Opening(page: .thread(projectId: nil, workspaceId: nil), context: c, refusal: nil)
        }
        // Ducks own their branch: the Stream the caller named, else Pond-wide. Nothing to choose, no picker.
        if subject.ducksMode {
            var c = PondThreadContext(pondId: id, pondName: name, projectId: projectId ?? "", choice: stream.map { .existing($0) } ?? .new, showsPicker: false)
            if PondSharing.isSharedWithMe(pond), let pond { c.ownerMac = PondSharing.sharerName(pond) ?? "" }
            c.pondWide = stream == nil && c.ownerMac == nil
            c.defaults = answer.defaults
            return Opening(page: .thread(projectId: projectId, workspaceId: stream), context: c, refusal: refusal)
        }
        // Flag off (kept): a plain folder has no Streams and shows no picker; a repository Pond starts in Main unless a Stream was named.
        let choice: StartThreadStream = stream.map { .existing($0) }
            ?? (subject.isPlainFolder ? .new : NewChatIn.defaultChoice(hasMain: subject.hasMain, requestedStream: nil, newestStream: nil))
        var c = PondThreadContext(pondId: id, pondName: name, projectId: projectId ?? "", choice: choice, showsPicker: !subject.isPlainFolder)
        if PondSharing.isSharedWithMe(pond), let pond { c.ownerMac = PondSharing.sharerName(pond) ?? "" }
        c.defaults = answer.defaults
        return Opening(page: .thread(projectId: projectId, workspaceId: stream), context: c, refusal: refusal)
    }
}

/// The sentence of a refused start, kept for the control that was pressed until that Pond starts again. The Dashboard draws
/// it under its start button; it is never `PondsModel.note`, and a page appearing does not clear it before it was seen.
public struct StartRefusals: Sendable, Equatable {
    private var byPond: [String: String] = [:]
    public init() {}

    public func sentence(for key: String) -> String? { byPond[key] }
    public mutating func record(_ sentence: String, for key: String) { byPond[key] = sentence }
    public mutating func clear(_ key: String) { byPond[key] = nil }
}
