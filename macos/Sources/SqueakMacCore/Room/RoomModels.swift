import Foundation

// The pond room's wire shapes (`GET /native/projects/<id>/room`). Every field is read leniently: an unknown kind or
// level reads as a message in the room, a missing optional is nil, so a newer host never breaks the app.

public enum RoomAuthorKind: String, Sendable, Equatable { case person, agent, squeak }
public enum RoomPostKind: String, Sendable, Equatable { case working, done, needs, message, handoff, plan }
public enum RoomLevel: String, Sendable, Equatable { case room, agents }

public struct RoomAuthor: Sendable, Equatable, Decodable {
    public var kind: RoomAuthorKind
    public var id: String?
    public var name: String

    public init(kind: RoomAuthorKind, id: String? = nil, name: String) { self.kind = kind; self.id = id; self.name = name }

    private enum CodingKeys: String, CodingKey { case kind, id, name }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(RoomAuthorKind.init(rawValue:)) ?? .agent
        id = try? c.decode(String.self, forKey: .id)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
    }
}

/// A canvas the Task made or changed, on a duck's done line. The host attaches it; the duck says nothing about it.
public struct RoomCanvasCard: Sendable, Equatable, Decodable, Identifiable {
    /// The wire id a Member's Mac asks for the view-only bundle by.
    public var id: String
    /// The canvas folder on the Owner's Mac.
    public var path: String
    public var title: String
    public var artboards: Int

    public init(id: String, path: String = "", title: String, artboards: Int) {
        self.id = id; self.path = path; self.title = title; self.artboards = artboards
    }

    private enum CodingKeys: String, CodingKey { case id, path, title, artboards }
    /// A Member's card has no folder (it stays on the Owner's Mac): `path` is empty and the card opens by `id`.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        path = (try? c.decode(String.self, forKey: .path)) ?? ""
        title = try c.decode(String.self, forKey: .title)
        artboards = (try? c.decode(Int.self, forKey: .artboards)) ?? 0
    }

    /// "Canvas \u{00B7} Beta \u{00B7} 3 Pads": a canvas has no kind.
    public var subtitle: String { "\(CanvasWords.name) \u{00B7} \(CanvasWords.padCount(artboards))" }

    /// What the canvas opens by: the Owner's own folder, or (for a Member) the id of the Owner's view-only bundle.
    public func openPath(memberView: Bool) -> String { memberView ? id : path }
}

/// The status words of a Room card (spec 17). An unknown word still draws (as its own text), so a newer daemon never hides a card.
public enum RoomCardStatus: Sendable, Equatable {
    case ready, done, inProgress, blocked, needsYou
    case other(String)

    public init(words: String) {
        switch words {
        case "Ready to try": self = .ready
        case "Done": self = .done
        case "In progress": self = .inProgress
        case "Blocked": self = .blocked
        case "Needs you": self = .needsYou
        default: self = .other(words)
        }
    }

    public var words: String {
        switch self {
        case .ready: "Ready to try"
        case .done: "Done"
        case .inProgress: "In progress"
        case .blocked: "Blocked"
        case .needsYou: "Needs you"
        case .other(let w): w
        }
    }

    /// Blocked and Needs you wait on a person: a `warning` triangle beside the words, never red (red is failure only, DESIGN.md).
    public var waitsOnYou: Bool { self == .blocked || self == .needsYou }
}

/// A Duck's Room post as a short card (the daemon's `RoomPost.card`, served only while the `roomCards` flag is on).
public struct RoomCard: Sendable, Equatable, Decodable {
    public static let maxPoints = 4
    public var headline: String
    public var status: RoomCardStatus
    public var points: [String]
    public var forYou: String?
    /// The long write-up behind Details.
    public var details: String?

    public init(headline: String, status: RoomCardStatus, points: [String] = [], forYou: String? = nil, details: String? = nil) {
        self.headline = headline; self.status = status; self.points = points; self.forYou = forYou; self.details = details
    }

    private enum CodingKeys: String, CodingKey { case headline, status, points, forYou, details }
    /// A card with no headline is not a card (the post falls back to its text).
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let h = try c.decode(String.self, forKey: .headline).trimmingCharacters(in: .whitespacesAndNewlines)
        guard !h.isEmpty else { throw DecodingError.dataCorruptedError(forKey: .headline, in: c, debugDescription: "empty headline") }
        headline = h
        status = RoomCardStatus(words: (try? c.decode(String.self, forKey: .status)) ?? "")
        points = Array(((try? c.decode([String].self, forKey: .points)) ?? []).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }.prefix(Self.maxPoints))
        forYou = (try? c.decode(String.self, forKey: .forYou)).flatMap { $0.isEmpty ? nil : $0 }
        details = (try? c.decode(String.self, forKey: .details)).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The card as plain lines (Copy, Reply's quote, VoiceOver): "Headline - Status", the points, then the For you line.
    public var plain: String {
        var lines = ["\(headline) \u{00B7} \(status.words)"]
        lines += points.map { "\u{2022} \($0)" }
        if let forYou { lines.append("For you: \(forYou)") }
        return lines.joined(separator: "\n")
    }

    /// What Details opens: the card's own write-up, else the post's whole message; nil hides the button.
    public func detailsText(fullBody: String?) -> String? { details ?? fullBody }
}

public struct RoomPost: Sendable, Equatable, Decodable, Identifiable {
    public var seq: Int
    public var id: String
    public var author: RoomAuthor
    public var sessionId: String?
    public var kind: RoomPostKind
    public var level: RoomLevel
    public var text: String
    public var toSessionId: String?
    /// The receiving duck's name, decided by the host (the chat title when it has no name); nil for a host that sends none.
    public var toName: String?
    /// What a one-line status post expands to (a spec+plan card's body); nil for a host that sends none.
    public var detail: String?
    /// A Duck-to-Duck message in one or two plain sentences; nil from a host that sends none (the line is made from the text).
    public var summary: String?
    /// The whole original message of a Duck-to-Duck post (`text` may be clipped); nil from a host that sends none.
    public var fullBody: String?
    /// The retired "Duck update" card. Decoded so a page never fails; the post draws as its plain text.
    public var card: RoomCard?
    /// The spec+plan card a person's comment is on.
    public var replyTo: String?
    /// 19.5 (flag `roomPostThreads`): the post that starts the thread this one is a reply in; nil from a host with threads off.
    public var threadOf: String?
    /// 19.5: who reacted with what, `{ emoji: [actor id] }`, earliest first within an emoji; empty from a host that sends none.
    public var reactions: [String: [String]] = [:]
    /// 19.4: the author deleted it (its text is then empty); false from a host that never says.
    public var deleted = false
    /// Pictures and files a person attached; empty for a host that does not send them.
    public var attachments: [RoomAttachment] = []
    /// The canvases the Task made or changed (a done line); empty for a host that sends none.
    public var canvases: [RoomCanvasCard] = []
    /// The Duck's turn the post came from (the host's bare turn id or `<sessionId>:<turnId>`), so a tap opens its chat at that
    /// turn. Optional: a host that sends none opens the chat at its end.
    public var turnId: String?
    /// The host wrote this post itself from the turn's result because the Duck did not post: shown with a quiet "written by Squeak".
    public var fallback: Bool = false
    /// The daemon wrote this post for the Duck (`onBehalf` on the wire): a finish line, or a trace line. Absent reads false.
    public var onBehalf: Bool = false
    /// A Duck's Room-level done post: the Stream it was written from (its workspace id, or "main"), that Stream's branch and the
    /// pull request number known at post time. All nil from a host that records none, and on any other kind of post.
    public var streamId: String?
    public var branch: String?
    public var pr: Int?
    /// Milliseconds since 1970.
    public var at: Int64

    /// The id prefix of a line Squeak wrote for a Duck (`FINISH_ID_PREFIX`), and of a trace line among those (`TRACE_ID_PREFIX`).
    public static let traceIdPrefix = "fb:trace:"
    /// "Upma changed the timer for Sibhi": Squeak's one-line trace of a direct-chat turn. The wire marks it by `onBehalf` and its id.
    public var isTrace: Bool { onBehalf && id.hasPrefix(Self.traceIdPrefix) }

    public init(
        seq: Int, id: String, author: RoomAuthor, sessionId: String? = nil, kind: RoomPostKind = .message,
        level: RoomLevel = .room, text: String, toSessionId: String? = nil, detail: String? = nil, replyTo: String? = nil,
        attachments: [RoomAttachment] = [], turnId: String? = nil, fallback: Bool = false, at: Int64
    ) {
        self.turnId = turnId; self.fallback = fallback
        self.detail = detail; self.replyTo = replyTo
        self.seq = seq; self.id = id; self.author = author; self.sessionId = sessionId; self.kind = kind
        self.level = level; self.text = text; self.toSessionId = toSessionId; self.attachments = attachments; self.at = at
    }

    private enum CodingKeys: String, CodingKey { case seq, id, author, sessionId, kind, level, text, toSessionId, toName, detail, summary, fullBody, card, replyTo, threadOf, reactions, deletedAt, attachments, canvases, turnId, fallback, onBehalf, streamId, branch, pr, at }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A post with no seq or id cannot be placed; the page drops it (see `Failable`).
        seq = try c.decode(Int.self, forKey: .seq)
        id = try c.decode(String.self, forKey: .id)
        author = (try? c.decode(RoomAuthor.self, forKey: .author)) ?? RoomAuthor(kind: .agent, name: "")
        sessionId = try? c.decode(String.self, forKey: .sessionId)
        kind = (try? c.decode(String.self, forKey: .kind)).flatMap(RoomPostKind.init(rawValue:)) ?? .message
        level = (try? c.decode(String.self, forKey: .level)).flatMap(RoomLevel.init(rawValue:)) ?? .room
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        toSessionId = try? c.decode(String.self, forKey: .toSessionId)
        toName = (try? c.decode(String.self, forKey: .toName)).flatMap { $0.isEmpty ? nil : $0 }
        detail = try? c.decode(String.self, forKey: .detail)
        summary = (try? c.decode(String.self, forKey: .summary)).flatMap { $0.isEmpty ? nil : $0 }
        fullBody = (try? c.decode(String.self, forKey: .fullBody)).flatMap { $0.isEmpty ? nil : $0 }
        card = try? c.decode(RoomCard.self, forKey: .card)
        replyTo = try? c.decode(String.self, forKey: .replyTo)
        threadOf = (try? c.decode(String.self, forKey: .threadOf)).flatMap { $0.isEmpty ? nil : $0 }
        reactions = ((try? c.decode([String: [String]].self, forKey: .reactions)) ?? [:]).filter { !$0.value.isEmpty }
        deleted = (try? c.decode(Int64.self, forKey: .deletedAt)) != nil
        attachments = ((try? c.decode([Failable<RoomAttachment>].self, forKey: .attachments)) ?? []).compactMap(\.value)
        canvases = ((try? c.decode([Failable<RoomCanvasCard>].self, forKey: .canvases)) ?? []).compactMap(\.value)
        turnId = (try? c.decode(String.self, forKey: .turnId)).flatMap { $0.isEmpty ? nil : $0 }
        onBehalf = (try? c.decode(Bool.self, forKey: .onBehalf)) ?? false
        streamId = (try? c.decode(String.self, forKey: .streamId)).flatMap { $0.isEmpty ? nil : $0 }
        branch = (try? c.decode(String.self, forKey: .branch)).flatMap { $0.isEmpty ? nil : $0 }
        pr = (try? c.decode(Int.self, forKey: .pr)).flatMap { $0 > 0 ? $0 : nil }
        fallback = ((try? c.decode(Bool.self, forKey: .fallback)) ?? false) || (onBehalf && !id.hasPrefix(Self.traceIdPrefix))
        at = (try? c.decode(Int64.self, forKey: .at)) ?? 0
    }
}

public enum RoomThreadState: String, Sendable, Equatable { case working, waiting, idle, error }

public struct RoomThread: Sendable, Equatable, Decodable, Identifiable {
    public var sessionId: String
    public var title: String
    public var agent: String?
    public var state: RoomThreadState
    /// The daemon's one-chat rollup (`chatStatus`). Nil on a Member's Room page (only the Owner's Mac rolls a chat up), which draws idle.
    /// Presence reads this, never `state`.
    public var chatStatus: StatusRollup?
    public var workingOn: String?
    public var workingOnAt: Int64?
    /// How its last turn ended: finished, stopped, error or idle. Nil before the chat's first turn ends.
    public var lastState: String?
    /// Milliseconds since 1970 of that end (else the chat's last activity).
    public var lastAt: Int64?
    /// Room v2 (all optional: set only while the chat has one). `set_progress`, the open question with its lettered options,
    /// the current turn's start (ms) and the stream's changed-file count.
    public var progress: RoomProgress?
    public var ask: RoomAsk?
    public var turnStartedAt: Int64?
    public var filesChanged: Int?
    /// Ducks (CONTRACT-ducks): the person's chosen name (else the title), a one-line role, open or closed and the last activity.
    /// All optional: a chat that is no Duck's has none (name = title, open).
    public var name: String?
    public var role: String?
    public var isOpen: Bool
    public var lastActiveAt: Int64?
    /// Pond-level ducks: the duck's own id, the seed its colour comes from, and where it works. All optional: set only on a Duck row.
    public var duckId: String?
    public var colourSeed: String?
    public var place: RoomPlace?
    /// The Streams the Duck has joined, in join order; empty when none.
    public var streams: [RoomStream] = []
    /// A Closed Duck's last summary line, when the host has one.
    public var lastSummary: String?
    /// The daemon's worded sidebar caption ("now: Running swift test…"); nil when the daemon sends none. Drawn, never composed.
    public var caption: String?
    public var id: String { sessionId }

    /// The duck's name: the chosen one, else the chat's title.
    public var duckName: String {
        if let n = name?.trimmingCharacters(in: .whitespaces), !n.isEmpty { return n }
        let t = title.trimmingCharacters(in: .whitespaces)
        return t.isEmpty ? "Duck" : t
    }
    /// What the Duck is known by in the @ picker, and what picking it types: its name, open or closed (the daemon wakes a Closed
    /// Duck by name). Only a nameless import falls back to its chat title, else "Untitled chat".
    public var heading: String {
        if isOpen { return duckName }
        if let n = name?.trimmingCharacters(in: .whitespaces), !n.isEmpty { return n }
        return RoomRoster.untitledFallback(title)
    }

    public init(
        sessionId: String, title: String, agent: String? = nil, state: RoomThreadState, workingOn: String? = nil, workingOnAt: Int64? = nil,
        lastState: String? = nil, lastAt: Int64? = nil, progress: RoomProgress? = nil, ask: RoomAsk? = nil, turnStartedAt: Int64? = nil, filesChanged: Int? = nil,
        name: String? = nil, role: String? = nil, isOpen: Bool = true, lastActiveAt: Int64? = nil,
        chatStatus: StatusRollup? = nil
    ) {
        // A fixture built from the `state` word reads as that state's rollup unless the caller gives one (a host always sends its own).
        self.chatStatus = chatStatus ?? PondDuck.rollup(of: state)
        self.name = name; self.role = role; self.isOpen = isOpen; self.lastActiveAt = lastActiveAt
        self.sessionId = sessionId; self.title = title; self.agent = agent; self.state = state
        self.workingOn = workingOn; self.workingOnAt = workingOnAt; self.lastState = lastState; self.lastAt = lastAt
        self.progress = progress; self.ask = ask; self.turnStartedAt = turnStartedAt; self.filesChanged = filesChanged
    }

    private enum CodingKeys: String, CodingKey {
        case sessionId, title, agent, state, workingOn, workingOnAt, lastState, lastAt, progress, ask, turnStartedAt, filesChanged
        case name, role, open, lastActiveAt, duckId, colourSeed, place, streams, lastSummary, chatStatus, caption
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        agent = try? c.decode(String.self, forKey: .agent)
        state = (try? c.decode(String.self, forKey: .state)).flatMap(RoomThreadState.init(rawValue:)) ?? .idle
        chatStatus = c.lenient(StatusRollup.self, .chatStatus)
        workingOn = (try? c.decode(String.self, forKey: .workingOn)).flatMap { $0.isEmpty ? nil : $0 }
        workingOnAt = try? c.decode(Int64.self, forKey: .workingOnAt)
        lastState = try? c.decode(String.self, forKey: .lastState)
        lastAt = try? c.decode(Int64.self, forKey: .lastAt)
        progress = try? c.decode(RoomProgress.self, forKey: .progress)
        ask = (try? c.decode(RoomAsk.self, forKey: .ask)).flatMap { $0.options.isEmpty && $0.question.isEmpty ? nil : $0 }
        turnStartedAt = try? c.decode(Int64.self, forKey: .turnStartedAt)
        filesChanged = try? c.decode(Int.self, forKey: .filesChanged)
        name = (try? c.decode(String.self, forKey: .name)).flatMap { $0.isEmpty ? nil : $0 }
        role = (try? c.decode(String.self, forKey: .role)).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        isOpen = c.duckIsOpen(.open)
        lastActiveAt = try? c.decode(Int64.self, forKey: .lastActiveAt)
        duckId = (try? c.decode(String.self, forKey: .duckId)).flatMap { $0.isEmpty ? nil : $0 }
        colourSeed = (try? c.decode(String.self, forKey: .colourSeed)).flatMap { $0.isEmpty ? nil : $0 }
        place = try? c.decode(RoomPlace.self, forKey: .place)
        lastSummary = (try? c.decode(String.self, forKey: .lastSummary)).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 }
        streams = c.streams(forKey: .streams)
        caption = DuckRowCaption.clean(try? c.decode(String.self, forKey: .caption))
    }
}

/// Where a duck works: a stream (a branch of the pond's repository). Absent: Main, a plain folder, or no job yet.
public struct RoomPlace: Sendable, Equatable, Decodable {
    public var kind: String
    public var workspaceId: String?
    public var branch: String?
    public init(kind: String = "stream", workspaceId: String? = nil, branch: String? = nil) { self.kind = kind; self.workspaceId = workspaceId; self.branch = branch }
}

extension KeyedDecodingContainer {
    /// Whether a Duck is open: the daemon's `open` flag. Optional: a chat row that is no Duck's carries none, and reads open.
    func duckIsOpen(_ key: Key) -> Bool { (try? decode(Bool.self, forKey: key)) ?? true }
}

public enum RoomDucklingState: String, Sendable, Equatable { case running, done, failed }

public struct RoomDuckling: Sendable, Equatable, Decodable, Identifiable {
    public var label: String
    public var state: RoomDucklingState
    public var id: String { label }
    public init(label: String, state: RoomDucklingState = .running) { self.label = label; self.state = state }
    private enum CodingKeys: String, CodingKey { case label, state }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = try c.decode(String.self, forKey: .label)
        state = (try? c.decode(String.self, forKey: .state)).flatMap(RoomDucklingState.init(rawValue:)) ?? .running
    }
}

/// The subagents of one turn ("handed 2 pieces to ducklings").
public struct RoomDucklings: Sendable, Equatable, Decodable {
    public var count: Int
    public var done: Int
    public var items: [RoomDuckling]
    public init(count: Int, done: Int = 0, items: [RoomDuckling] = []) { self.count = count; self.done = done; self.items = items }
    private enum CodingKeys: String, CodingKey { case count, done, items }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let items = ((try? c.decode([Failable<RoomDuckling>].self, forKey: .items)) ?? []).compactMap(\.value)
        let n = (try? c.decode(Int.self, forKey: .count)) ?? items.count
        guard n >= 1 else { throw DecodingError.dataCorruptedError(forKey: .count, in: c, debugDescription: "count") }
        count = n
        done = (try? c.decode(Int.self, forKey: .done)) ?? items.filter { $0.state == .done }.count
        self.items = items
    }
}

/// "3 of 5". A total below one reads as no progress.
public struct RoomProgress: Sendable, Equatable, Decodable {
    public var current: Int
    public var total: Int
    public var label: String?
    public init(current: Int, total: Int, label: String? = nil) { self.current = current; self.total = total; self.label = label }
    private enum CodingKeys: String, CodingKey { case current, total, label }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        current = try c.decode(Int.self, forKey: .current)
        total = try c.decode(Int.self, forKey: .total)
        label = try? c.decode(String.self, forKey: .label)
        guard total >= 1 else { throw DecodingError.dataCorruptedError(forKey: .total, in: c, debugDescription: "total") }
    }
    /// 0...1 for the bar.
    public var fraction: Double { total > 0 ? min(1, max(0, Double(current) / Double(total))) : 0 }
}

public struct RoomAskOption: Sendable, Equatable, Decodable, Identifiable {
    public var letter: String
    public var text: String
    public var recommended: Bool
    public var id: String { letter }
    public init(letter: String, text: String, recommended: Bool = false) { self.letter = letter; self.text = text; self.recommended = recommended }
    private enum CodingKeys: String, CodingKey { case letter, text, recommended }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        letter = try c.decode(String.self, forKey: .letter)
        text = (try? c.decode(String.self, forKey: .text)) ?? ""
        recommended = (try? c.decode(Bool.self, forKey: .recommended)) ?? false
    }
}

/// How a Duck's question is answered (13.7a): two Yes/No buttons, one button per option, or the plain reply box.
public enum RoomAskFormat: String, Sendable, Equatable { case yesno, choices, text }

/// How soon the person is needed (13.7a): `whenever` can wait and is drawn quieter.
public enum RoomAskUrgency: String, Sendable, Equatable { case now, whenever }

/// The question a needs-you thread is waiting on, with its lettered options (may be none: a free-text question).
public struct RoomAsk: Sendable, Equatable, Decodable {
    public var question: String
    public var options: [RoomAskOption]
    /// The host's word for how it is answered; nil from a host that sends none (an older ask reads from its options).
    public var format: RoomAskFormat?
    /// The host's word for how soon; nil reads as `now`.
    public var urgency: RoomAskUrgency?
    /// Set when the Duck asked with its question tool: an option answers that request (the same answer the chat's card sends), and either place settles it.
    public var requestId: String?
    public init(question: String, options: [RoomAskOption] = [], requestId: String? = nil, format: RoomAskFormat? = nil, urgency: RoomAskUrgency? = nil) {
        self.question = question; self.options = options; self.requestId = requestId; self.format = format; self.urgency = urgency
    }
    private enum CodingKeys: String, CodingKey { case question, options, requestId, format, urgency }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        question = (try? c.decode(String.self, forKey: .question)) ?? ""
        options = ((try? c.decode([Failable<RoomAskOption>].self, forKey: .options)) ?? []).compactMap(\.value)
        requestId = try? c.decodeIfPresent(String.self, forKey: .requestId)
        format = (try? c.decodeIfPresent(String.self, forKey: .format)).flatMap { $0 }.flatMap(RoomAskFormat.init(rawValue:))
        urgency = (try? c.decodeIfPresent(String.self, forKey: .urgency)).flatMap { $0 }.flatMap(RoomAskUrgency.init(rawValue:))
    }
}

public enum RoomTurnOutcome: String, Sendable, Equatable { case finished, stopped, error }

public struct RoomTurnAuthor: Sendable, Equatable, Decodable {
    public var name: String
    public var me: Bool
    public init(name: String, me: Bool = false) { self.name = name; self.me = me }
    private enum CodingKeys: String, CodingKey { case name, me }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        name = (try? c.decode(String.self, forKey: .name)) ?? ""
        me = (try? c.decode(Bool.self, forKey: .me)) ?? false
    }
}

public struct RoomTurnAnswer: Sendable, Equatable, Decodable {
    public var letter: String
    public var question: String
    /// The chosen option's own text, when the host matched it ("A \u{2014} <option>"); nil when the host matched no option.
    public var option: String?
    public init(letter: String, question: String, option: String? = nil) { self.letter = letter; self.question = question; self.option = option }
    private enum CodingKeys: String, CodingKey { case letter, question, option }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        letter = try c.decode(String.self, forKey: .letter)
        question = try c.decode(String.self, forKey: .question)
        option = (try? c.decode(String.self, forKey: .option)).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// One turn of a thread (room v2): its id is `<sessionId>:<turnId>` and the same id is updated in place.
public struct RoomTurn: Sendable, Equatable, Decodable, Identifiable {
    public var id: String
    public var sessionId: String
    public var threadTitle: String
    public var agent: String?
    public var startedAt: Int64
    public var endedAt: Int64?
    /// Nil while the turn runs.
    public var outcome: RoomTurnOutcome?
    public var prompt: String
    public var author: RoomTurnAuthor
    public var answer: RoomTurnAnswer?
    public var outcomeText: String?
    public var durationMs: Int64?
    public var filesChanged: Int?
    public var intent: String?
    public var progress: RoomProgress?
    public var ducklings: RoomDucklings?

    public init(
        id: String, sessionId: String, threadTitle: String, agent: String? = nil, startedAt: Int64, endedAt: Int64? = nil,
        outcome: RoomTurnOutcome? = nil, prompt: String = "", author: RoomTurnAuthor = RoomTurnAuthor(name: ""), answer: RoomTurnAnswer? = nil,
        outcomeText: String? = nil, durationMs: Int64? = nil, filesChanged: Int? = nil, intent: String? = nil, progress: RoomProgress? = nil, ducklings: RoomDucklings? = nil
    ) {
        self.ducklings = ducklings
        self.id = id; self.sessionId = sessionId; self.threadTitle = threadTitle; self.agent = agent; self.startedAt = startedAt
        self.endedAt = endedAt; self.outcome = outcome; self.prompt = prompt; self.author = author; self.answer = answer
        self.outcomeText = outcomeText; self.durationMs = durationMs; self.filesChanged = filesChanged; self.intent = intent; self.progress = progress
    }

    private enum CodingKeys: String, CodingKey {
        case id, sessionId, threadTitle, agent, startedAt, endedAt, outcome, prompt, author, answer, outcomeText, durationMs, filesChanged, intent, progress, ducklings
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        // A turn with no id, session or start cannot be placed; the page drops it.
        id = try c.decode(String.self, forKey: .id)
        sessionId = try c.decode(String.self, forKey: .sessionId)
        startedAt = try c.decode(Int64.self, forKey: .startedAt)
        threadTitle = (try? c.decode(String.self, forKey: .threadTitle)) ?? ""
        agent = try? c.decode(String.self, forKey: .agent)
        endedAt = try? c.decode(Int64.self, forKey: .endedAt)
        outcome = (try? c.decode(String.self, forKey: .outcome)).flatMap(RoomTurnOutcome.init(rawValue:))
        prompt = (try? c.decode(String.self, forKey: .prompt)) ?? ""
        author = (try? c.decode(RoomTurnAuthor.self, forKey: .author)) ?? RoomTurnAuthor(name: "")
        answer = try? c.decode(RoomTurnAnswer.self, forKey: .answer)
        outcomeText = (try? c.decode(String.self, forKey: .outcomeText)).flatMap { $0.isEmpty ? nil : $0 }
        durationMs = try? c.decode(Int64.self, forKey: .durationMs)
        filesChanged = try? c.decode(Int.self, forKey: .filesChanged)
        intent = (try? c.decode(String.self, forKey: .intent)).flatMap { $0.isEmpty ? nil : $0 }
        progress = try? c.decode(RoomProgress.self, forKey: .progress)
        ducklings = try? c.decode(RoomDucklings.self, forKey: .ducklings)
    }
}

public struct RoomPage: Sendable, Equatable, Decodable {
    public var posts: [RoomPost]
    public var latestSeq: Int
    public var threads: [RoomThread]
    /// Decoded so a page that still carries turns never fails; the Mac no longer draws turns (the Room reads Ducks from `threads` and cards).
    public var turns: [RoomTurn]?
    /// Room jobs: nil when the host does not serve them (the room then shows nothing new).
    public var tasks: [RoomTask]?
    /// A Member's page only: the one sentence shown while the Owner's Mac is not running ("Sam's Mac is offline; ...").
    public var ownerOffline: String?
    /// A Member's page only: false when the Owner turned off messaging for this Member (the Room is read-only).
    public var canPost: Bool
    /// The Owner's Needs-you list in the host's one order (13.7b): thread session ids and `access:<key>` ids. Nil or empty when the
    /// host sent none; the Mac never sorts on its own.
    public var needsYouOrder: [String]?
    /// 19.5: the host serves replies and reactions (its flag `roomPostThreads` is on); false from a host that says nothing.
    public var postThreads: Bool
    /// What the Pond's Ducks made, from the host's `shelf[]`; nil when the host sent none (an empty Shelf).
    public var shelf: [ShelfItem]?
    /// A Member's page only: what became of the decisions they pressed (Member Room v3); nil when the host sent none.
    public var decisions: [MemberDecision]?
    /// Attention's views for this Room (the Pond's, each open Duck's thread, the header counts); nil from a daemon without Attention.
    public var attention: RoomAttention?

    public init(posts: [RoomPost] = [], latestSeq: Int = 0, threads: [RoomThread] = [], turns: [RoomTurn]? = nil, tasks: [RoomTask]? = nil, ownerOffline: String? = nil, canPost: Bool = true, needsYouOrder: [String]? = nil, postThreads: Bool = false, shelf: [ShelfItem]? = nil, decisions: [MemberDecision]? = nil, attention: RoomAttention? = nil) {
        self.postThreads = postThreads; self.shelf = shelf; self.decisions = decisions; self.attention = attention
        self.posts = posts; self.latestSeq = latestSeq; self.threads = threads; self.turns = turns; self.tasks = tasks
        self.ownerOffline = ownerOffline; self.canPost = canPost; self.needsYouOrder = needsYouOrder
    }

    private enum CodingKeys: String, CodingKey { case posts, latestSeq, threads, turns, tasks, ownerOffline, canPost, needsYouOrder, postThreads, shelf, decisions, attention }
    private struct OfflineLine: Decodable { var line: String? }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        posts = ((try? c.decode([Failable<RoomPost>].self, forKey: .posts)) ?? []).compactMap(\.value)
        threads = ((try? c.decode([Failable<RoomThread>].self, forKey: .threads)) ?? []).compactMap(\.value)
        latestSeq = (try? c.decode(Int.self, forKey: .latestSeq)) ?? posts.map(\.seq).max() ?? 0
        turns = (try? c.decode([Failable<RoomTurn>].self, forKey: .turns)).map { $0.compactMap(\.value) }
        tasks = (try? c.decode([Failable<RoomTask>].self, forKey: .tasks)).map { $0.compactMap(\.value) }
        ownerOffline = (try? c.decode(OfflineLine.self, forKey: .ownerOffline))?.line
        canPost = (try? c.decode(Bool.self, forKey: .canPost)) ?? true
        needsYouOrder = (try? c.decode([Failable<String>].self, forKey: .needsYouOrder)).map { $0.compactMap(\.value) }
        postThreads = (try? c.decode(Bool.self, forKey: .postThreads)) ?? false
        shelf = (try? c.decode([Failable<ShelfItem>].self, forKey: .shelf)).map { $0.compactMap(\.value) }
        decisions = (try? c.decode([Failable<MemberDecision>].self, forKey: .decisions)).map { $0.compactMap(\.value) }
        attention = try? c.decode(RoomAttention.self, forKey: .attention)
    }
}
