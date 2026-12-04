import Foundation

/// What the desk's duck is doing, as `/state.deskGlance.mood` says (spec 27.1). The daemon decides; the Mac only maps it to
/// an animation. A word this build does not know reads asleep, the calmest one.
public enum DeskMood: String, Sendable, Equatable, CaseIterable {
    case asleep, idle, working, needsYou = "needs_you", offline, finished
}

/// `/state.deskGlance`: the data the menu bar popout and the floating duck's popout draw (spec 27). The daemon groups and
/// sorts it (Needs you in the one Needs-you order, Ducks working by Pond, only Rooms with something unread); this reads it
/// and derives nothing. Rows that cannot be read are dropped, never half drawn.
public struct DeskGlanceState: Decodable, Sendable, Equatable {
    public struct NeedsYou: Decodable, Sendable, Equatable {
        public var key: String
        public var title: String?
        public var duckName: String?
        /// The directory's Pond id; nil for a chat in no Pond.
        public var pondId: String?
        /// One of the daemon's reasons (approval, question, plan, looping, stalled, failed, access); the word as sent.
        public var reason: String
        /// "now" or "whenever".
        public var urgency: String
        public var since: Date?
        /// The question the chat closes on, when it asked one.
        public var ask: String?

        enum CodingKeys: String, CodingKey { case key, title, duckName, pondId, reason, urgency, since, ask }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            key = try c.decode(String.self, forKey: .key)
            title = c.lenient(String.self, .title)
            duckName = c.lenient(String.self, .duckName)
            pondId = c.lenient(String.self, .pondId)
            reason = c.lenient(String.self, .reason) ?? "question"
            urgency = c.lenient(String.self, .urgency) ?? "now"
            since = c.lenient(String.self, .since).flatMap(DaemonDate.parse)
            ask = c.lenient(String.self, .ask)
        }
    }

    public struct WorkingDuck: Decodable, Sendable, Equatable {
        public var key: String
        public var title: String?
        public var duckName: String?
        /// The one-line status the row carries.
        public var line: String?

        enum CodingKeys: String, CodingKey { case key, title, duckName, line }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            key = try c.decode(String.self, forKey: .key)
            title = c.lenient(String.self, .title)
            duckName = c.lenient(String.self, .duckName)
            line = c.lenient(String.self, .line)
        }
    }

    /// The Ducks working in one Pond, newest first; `pondId` nil groups chats in no Pond.
    public struct WorkingPond: Decodable, Sendable, Equatable {
        public var pondId: String?
        public var ducks: [WorkingDuck]

        enum CodingKeys: String, CodingKey { case pondId, ducks }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pondId = c.lenient(String.self, .pondId)
            ducks = (c.lenient([Failable<WorkingDuck>].self, .ducks) ?? []).compactMap(\.value)
        }
    }

    public struct Room: Decodable, Sendable, Equatable {
        public var pondId: String
        public var unread: Int
        public var mentions: Int

        enum CodingKeys: String, CodingKey { case pondId, unread, mentions }

        public init(pondId: String, unread: Int, mentions: Int) {
            self.pondId = pondId
            self.unread = unread
            self.mentions = mentions
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pondId = try c.decode(String.self, forKey: .pondId)
            unread = max(0, c.lenient(Int.self, .unread) ?? 0)
            mentions = max(0, c.lenient(Int.self, .mentions) ?? 0)
        }
    }

    /// A Duck's reply that just landed (the daemon keeps one for a minute): the floating duck's bubble shows it when it
    /// follows a Quick message. `text` is the daemon's choice of words, drawn as sent.
    public struct Reply: Decodable, Sendable, Equatable {
        public var key: String
        public var title: String?
        public var duckName: String?
        public var text: String
        public var at: Date

        enum CodingKeys: String, CodingKey { case key, title, duckName, text, at }

        public init(key: String, title: String? = nil, duckName: String? = nil, text: String, at: Date) {
            self.key = key
            self.title = title
            self.duckName = duckName
            self.text = text
            self.at = at
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            key = try c.decode(String.self, forKey: .key)
            text = try c.decode(String.self, forKey: .text)
            guard let when = c.lenient(String.self, .at).flatMap(DaemonDate.parse) else {
                throw DecodingError.dataCorruptedError(forKey: .at, in: c, debugDescription: "no time")
            }
            at = when
            title = c.lenient(String.self, .title)
            duckName = c.lenient(String.self, .duckName)
        }
    }

    public var mood: DeskMood
    public var needsYou: [NeedsYou]
    public var working: [WorkingPond]
    public var rooms: [Room]
    public var replies: [Reply]

    enum CodingKeys: String, CodingKey { case mood, needsYou, working, rooms, replies }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mood = c.lenient(String.self, .mood).flatMap(DeskMood.init(rawValue:)) ?? .asleep
        needsYou = (c.lenient([Failable<NeedsYou>].self, .needsYou) ?? []).compactMap(\.value)
        working = (c.lenient([Failable<WorkingPond>].self, .working) ?? []).compactMap(\.value)
        rooms = (c.lenient([Failable<Room>].self, .rooms) ?? []).compactMap(\.value)
        replies = (c.lenient([Failable<Reply>].self, .replies) ?? []).compactMap(\.value)
    }

    public init(mood: DeskMood = .asleep, needsYou: [NeedsYou] = [], working: [WorkingPond] = [], rooms: [Room] = [], replies: [Reply] = []) {
        self.replies = replies
        self.mood = mood
        self.needsYou = needsYou
        self.working = working
        self.rooms = rooms
    }
}
