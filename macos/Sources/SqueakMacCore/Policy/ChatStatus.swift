import Foundation

/// A chat's status as the daemon decided it (`src/shared/chat-status.ts`, the row field `chatStatus`): the one rule, so
/// the Mac draws it and decides nothing. Additive: no view reads it yet. Lenient like the rest of the row: a missing
/// field takes the safe default, and an unknown `needsYou.reason` (a newer daemon) reads as `.question`, so the chat
/// still shows as needing the person instead of vanishing from Needs you or failing the whole list.
public struct ChatStatus: Codable, Equatable, Hashable, Sendable {
    public var working: Bool
    public var busy: Bool
    public var needsYou: NeedsYou?
    public var recent: Bool
    /// The Duck's own turn is open. False when the turn finished and only Ducklings run: the Duck is then Ready, and the
    /// step label ("writing") has nothing to say. A daemon that sends no word reads as `working`.
    public var turnOpen: Bool
    /// Running Ducklings beside the Duck's own state; 0 when the daemon sends none.
    public var ducklingsRunning: Int
    /// A running Duckling silent for minutes: its own stall, never the Duck's.
    public var stalledDuckling: StalledDuckling?

    public struct StalledDuckling: Codable, Equatable, Hashable, Sendable {
        public var taskId: String
        public var title: String
        /// ISO time of the Duckling's last sign of life.
        public var since: String?

        public init(taskId: String, title: String, since: String? = nil) {
            self.taskId = taskId; self.title = title; self.since = since
        }
    }

    public struct NeedsYou: Codable, Equatable, Hashable, Sendable {
        public var reason: Reason
        /// ISO time the chat last changed, as the daemon wrote it; nil when it sent none.
        public var since: String?
        /// How soon the person is needed (13.7b): `whenever` waits quietly. Absent reads as `now`.
        public var urgency: String?
        /// A `whenever` ask: drawn quieter, never counted in the attention number. The host decides; this only reads its word.
        public var isQuiet: Bool { urgency == "whenever" }

        public init(reason: Reason, since: String? = nil, urgency: String? = nil) {
            self.reason = reason
            self.since = since
            self.urgency = urgency
        }

        enum CodingKeys: String, CodingKey { case reason, since, urgency }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            reason = (try? c.decodeIfPresent(Reason.self, forKey: .reason)) ?? .question
            since = (try? c.decodeIfPresent(String.self, forKey: .since)) ?? nil
            urgency = (try? c.decodeIfPresent(String.self, forKey: .urgency)) ?? nil
        }
    }

    public enum Reason: String, Codable, Equatable, Hashable, Sendable {
        case approval, question, plan, looping, stalled, failed

        public init(from decoder: Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Reason(rawValue: raw) ?? .question
        }
    }

    /// A row the host has not ruled on (the reply that creates a chat carries no `chatStatus`): nothing happening, not recent.
    public static let unruled = ChatStatus(working: false, busy: false, needsYou: nil, recent: false)

    public init(
        working: Bool, busy: Bool, needsYou: NeedsYou? = nil, recent: Bool, turnOpen: Bool? = nil, ducklingsRunning: Int = 0,
        stalledDuckling: StalledDuckling? = nil
    ) {
        self.working = working
        self.busy = busy
        self.needsYou = needsYou
        self.recent = recent
        self.turnOpen = turnOpen ?? working
        self.ducklingsRunning = ducklingsRunning
        self.stalledDuckling = stalledDuckling
    }

    enum CodingKeys: String, CodingKey { case working, busy, needsYou, recent, turnOpen, ducklingsRunning, stalledDuckling }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        working = (try? c.decodeIfPresent(Bool.self, forKey: .working)) ?? false
        busy = (try? c.decodeIfPresent(Bool.self, forKey: .busy)) ?? false
        needsYou = (try? c.decodeIfPresent(NeedsYou.self, forKey: .needsYou)) ?? nil
        // `recent` is true when the daemon had no date to judge by, so a missing field reads as recent.
        recent = (try? c.decodeIfPresent(Bool.self, forKey: .recent)) ?? true
        turnOpen = (try? c.decodeIfPresent(Bool.self, forKey: .turnOpen)) ?? working
        ducklingsRunning = (try? c.decodeIfPresent(Int.self, forKey: .ducklingsRunning)) ?? 0
        stalledDuckling = (try? c.decodeIfPresent(StalledDuckling.self, forKey: .stalledDuckling)) ?? nil
    }
}
