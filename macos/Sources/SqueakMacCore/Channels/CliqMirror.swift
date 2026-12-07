import Foundation

/// `GET /control/cliq/mirror`: Room in Cliq, guided. Everything on the screen is computed by the daemon (which step is
/// done, the exact text to copy, the Ponds that can be linked, newest first); this only decodes and draws. The handler
/// code holds the signing secret, so it is held only while the page is open and never logged.
public struct CliqMirrorView: Decodable, Sendable, Equatable {
    public struct Copy: Decodable, Sendable, Equatable, Identifiable {
        public var label: String
        public var `where`: String?
        public var value: String
        public var id: String { label }
        public init(label: String, where place: String? = nil, value: String) {
            self.label = label; self.where = place; self.value = value
        }
        enum CodingKeys: String, CodingKey { case label, `where`, value }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            label = c.lenient(String.self, .label) ?? ""
            `where` = c.lenient(String.self, .where)
            value = c.lenient(String.self, .value) ?? ""
        }
    }

    public struct Step: Decodable, Sendable, Equatable, Identifiable {
        public var id: String
        public var title: String
        public var detail: String
        public var done: Bool
        public var copies: [Copy]
        public init(id: String, title: String, detail: String, done: Bool, copies: [Copy] = []) {
            self.id = id; self.title = title; self.detail = detail; self.done = done; self.copies = copies
        }
        enum CodingKeys: String, CodingKey { case id, title, detail, done, copies }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            title = c.lenient(String.self, .title) ?? ""
            detail = c.lenient(String.self, .detail) ?? ""
            done = c.lenient(Bool.self, .done) ?? false
            copies = c.lenient([Copy].self, .copies) ?? []
        }
    }

    public struct Binding: Decodable, Sendable, Equatable, Identifiable {
        public var pondId: String
        public var pondName: String
        public var channelName: String
        public var chatId: String
        public var since: String
        public var botInChannel: Bool
        public var id: String { pondId }
        public init(pondId: String, pondName: String, channelName: String, chatId: String = "", since: String = "", botInChannel: Bool = false) {
            self.pondId = pondId; self.pondName = pondName; self.channelName = channelName
            self.chatId = chatId; self.since = since; self.botInChannel = botInChannel
        }
        enum CodingKeys: String, CodingKey { case pondId, pondName, channelName, chatId, since, botInChannel }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pondId = c.lenient(String.self, .pondId) ?? ""
            pondName = c.lenient(String.self, .pondName) ?? ""
            channelName = c.lenient(String.self, .channelName) ?? ""
            chatId = c.lenient(String.self, .chatId) ?? ""
            since = c.lenient(String.self, .since) ?? ""
            botInChannel = c.lenient(Bool.self, .botInChannel) ?? false
        }
    }

    public struct PondOption: Decodable, Sendable, Equatable, Identifiable {
        public var pondId: String
        public var pondName: String
        public var id: String { pondId }
        public init(pondId: String, pondName: String) { self.pondId = pondId; self.pondName = pondName }
        enum CodingKeys: String, CodingKey { case pondId, pondName }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pondId = c.lenient(String.self, .pondId) ?? ""
            pondName = c.lenient(String.self, .pondName) ?? ""
        }
    }

    public struct Check: Decodable, Sendable, Equatable {
        public var at: String
        public var ok: Bool
        /// Plain words, written by the daemon.
        public var message: String
        enum CodingKeys: String, CodingKey { case at, ok, message }
        public init(at: String = "", ok: Bool = false, message: String = "") {
            self.at = at; self.ok = ok; self.message = message
        }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            at = c.lenient(String.self, .at) ?? ""
            ok = c.lenient(Bool.self, .ok) ?? false
            message = c.lenient(String.self, .message) ?? ""
        }
    }

    public var steps: [Step]
    public var bindings: [Binding]
    public var ponds: [PondOption]
    public var lastCheck: Check?
    public var mirrorRunning: Bool
    public var note: String?

    public init(steps: [Step] = [], bindings: [Binding] = [], ponds: [PondOption] = [], lastCheck: Check? = nil,
                mirrorRunning: Bool = true, note: String? = nil) {
        self.steps = steps; self.bindings = bindings; self.ponds = ponds; self.lastCheck = lastCheck
        self.mirrorRunning = mirrorRunning; self.note = note
    }

    enum CodingKeys: String, CodingKey { case steps, bindings, ponds, lastCheck, mirrorRunning, note }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        steps = c.lenient([Step].self, .steps) ?? []
        bindings = c.lenient([Binding].self, .bindings) ?? []
        ponds = c.lenient([PondOption].self, .ponds) ?? []
        lastCheck = c.lenient(Check.self, .lastCheck)
        mirrorRunning = c.lenient(Bool.self, .mirrorRunning) ?? true
        note = c.lenient(String.self, .note)
    }
}

/// The answer to `bind` and `unbind`: the daemon's own sentence either way.
public struct CliqMirrorOutcome: Decodable, Sendable, Equatable {
    public var ok: Bool
    public var message: String?
    public var reason: String?
    public var channelName: String?

    /// The one line to show.
    public var text: String { (ok ? message : reason) ?? (ok ? "Done." : "Squeak couldn't do that.") }

    public init(ok: Bool, message: String? = nil, reason: String? = nil, channelName: String? = nil) {
        self.ok = ok; self.message = message; self.reason = reason; self.channelName = channelName
    }
    enum CodingKeys: String, CodingKey { case ok, message, reason, channelName }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        ok = c.lenient(Bool.self, .ok) ?? false
        message = c.lenient(String.self, .message)
        reason = c.lenient(String.self, .reason)
        channelName = c.lenient(String.self, .channelName)
    }
}

public enum CliqMirrorPage: Equatable, Sendable {
    /// The daemon predates the route.
    case outdated
    case loading
    case ready

    public static func page(_ view: CliqMirrorView?, outdated: Bool) -> CliqMirrorPage {
        if outdated { return .outdated }
        return view == nil ? .loading : .ready
    }

    /// "Linked 7 Dec" from the daemon's ISO time; empty when it is not readable.
    public static func sinceLabel(_ iso: String, locale: Locale = Locale(identifier: "en_US_POSIX"), timeZone: TimeZone = .current) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        guard let date = f.date(from: iso) ?? plain.date(from: iso) else { return "" }
        let out = DateFormatter()
        out.locale = locale
        out.timeZone = timeZone
        out.dateFormat = "d MMM"
        return "Linked \(out.string(from: date))"
    }
}
