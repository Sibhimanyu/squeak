import Foundation

/// `GET /control/cliq/wizard` and every wizard action: the whole Zoho Cliq setup as the daemon sees it. Decoding is
/// lenient like the other Cliq views. `pieces[].code` holds a signing secret: it is held for the open page only and
/// never logged (`Piece.description` hides it).
public struct CliqWizardView: Decodable, Sendable, Equatable {
    public struct Step: Decodable, Sendable, Equatable, Identifiable {
        public var id: String
        public var title: String
        public var done: Bool
        public var optional: Bool
        public init(id: String, title: String, done: Bool = false, optional: Bool = false) {
            self.id = id; self.title = title; self.done = done; self.optional = optional
        }
        enum CodingKeys: String, CodingKey { case id, title, done, optional }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            title = c.lenient(String.self, .title) ?? ""
            done = c.lenient(Bool.self, .done) ?? false
            optional = c.lenient(Bool.self, .optional) ?? false
        }
    }

    public struct Bot: Decodable, Sendable, Equatable {
        public var name: String
        public var description: String
        public var uniqueName: String
        public var openUrl: String
        public var settings: [String]
        public init(name: String = "", description: String = "", uniqueName: String = "", openUrl: String = "", settings: [String] = []) {
            self.name = name; self.description = description; self.uniqueName = uniqueName; self.openUrl = openUrl; self.settings = settings
        }
        enum CodingKeys: String, CodingKey { case name, description, uniqueName, openUrl, settings }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(String.self, .name) ?? ""
            description = c.lenient(String.self, .description) ?? ""
            uniqueName = c.lenient(String.self, .uniqueName) ?? ""
            openUrl = c.lenient(String.self, .openUrl) ?? ""
            settings = c.lenient([String].self, .settings) ?? []
        }
    }

    public struct Connection: Decodable, Sendable, Equatable {
        public var name: String
        public var scopes: [String]
        public var openUrl: String
        public init(name: String = "", scopes: [String] = [], openUrl: String = "") {
            self.name = name; self.scopes = scopes; self.openUrl = openUrl
        }
        enum CodingKeys: String, CodingKey { case name, scopes, openUrl }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(String.self, .name) ?? ""
            scopes = c.lenient([String].self, .scopes) ?? []
            openUrl = c.lenient(String.self, .openUrl) ?? ""
        }
    }

    public struct Key: Decodable, Sendable, Equatable {
        public var tokenSaved: Bool
        public var tokenUrl: String
        public var connection: Connection
        public init(tokenSaved: Bool = false, tokenUrl: String = "", connection: Connection = Connection()) {
            self.tokenSaved = tokenSaved; self.tokenUrl = tokenUrl; self.connection = connection
        }
        enum CodingKeys: String, CodingKey { case tokenSaved, tokenUrl, connection }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            tokenSaved = c.lenient(Bool.self, .tokenSaved) ?? false
            tokenUrl = c.lenient(String.self, .tokenUrl) ?? ""
            connection = c.lenient(Connection.self, .connection) ?? Connection()
        }
    }

    public struct Piece: Decodable, Sendable, Equatable, Identifiable, CustomStringConvertible {
        public var id: String
        public var title: String
        public var `where`: String
        /// Contains the secret. Never log it.
        public var code: String
        public var heard: Bool
        public var heardAt: String?
        public var description: String { "Piece(\(id), heard: \(heard))" }
        public init(id: String, title: String, where place: String = "", code: String = "", heard: Bool = false, heardAt: String? = nil) {
            self.id = id; self.title = title; self.where = place; self.code = code; self.heard = heard; self.heardAt = heardAt
        }
        enum CodingKeys: String, CodingKey { case id, title, `where`, code, heard, heardAt }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            title = c.lenient(String.self, .title) ?? ""
            `where` = c.lenient(String.self, .where) ?? ""
            code = c.lenient(String.self, .code) ?? ""
            heard = c.lenient(Bool.self, .heard) ?? false
            heardAt = c.lenient(String.self, .heardAt)
        }
    }

    public struct HeardOwner: Decodable, Sendable, Equatable {
        public var name: String
        public var email: String
        public var org: String
        public var cliqUserId: String
        public var at: String
        public init(name: String = "", email: String = "", org: String = "", cliqUserId: String = "", at: String = "") {
            self.name = name; self.email = email; self.org = org; self.cliqUserId = cliqUserId; self.at = at
        }
        enum CodingKeys: String, CodingKey { case name, email, org, cliqUserId, at }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(String.self, .name) ?? ""
            email = c.lenient(String.self, .email) ?? ""
            org = c.lenient(String.self, .org) ?? ""
            cliqUserId = c.lenient(String.self, .cliqUserId) ?? ""
            at = c.lenient(String.self, .at) ?? ""
        }
    }

    public struct Owner: Decodable, Sendable, Equatable {
        public var name: String
        public var email: String
        public var cliqUserId: String
        public init(name: String = "", email: String = "", cliqUserId: String = "") {
            self.name = name; self.email = email; self.cliqUserId = cliqUserId
        }
        enum CodingKeys: String, CodingKey { case name, email, cliqUserId }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.lenient(String.self, .name) ?? ""
            email = c.lenient(String.self, .email) ?? ""
            cliqUserId = c.lenient(String.self, .cliqUserId) ?? ""
        }
    }

    public struct Pond: Decodable, Sendable, Equatable, Identifiable {
        public var pondId: String
        public var pondName: String
        public var linked: Bool
        public var channelName: String?
        public var botInChannel: Bool
        public var threadsOn: Bool?
        public var id: String { pondId }
        public init(pondId: String, pondName: String, linked: Bool = false, channelName: String? = nil, botInChannel: Bool = false, threadsOn: Bool? = nil) {
            self.pondId = pondId; self.pondName = pondName; self.linked = linked; self.channelName = channelName
            self.botInChannel = botInChannel; self.threadsOn = threadsOn
        }
        enum CodingKeys: String, CodingKey { case pondId, pondName, linked, channelName, botInChannel, threadsOn }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            pondId = c.lenient(String.self, .pondId) ?? ""
            pondName = c.lenient(String.self, .pondName) ?? ""
            linked = c.lenient(Bool.self, .linked) ?? false
            channelName = c.lenient(String.self, .channelName)
            botInChannel = c.lenient(Bool.self, .botInChannel) ?? false
            threadsOn = c.lenient(Bool.self, .threadsOn)
        }
    }

    public struct Status: Decodable, Sendable, Equatable, Identifiable {
        public var id: String
        public var label: String
        public var ok: Bool
        public var fix: String?
        public init(id: String, label: String, ok: Bool, fix: String? = nil) {
            self.id = id; self.label = label; self.ok = ok; self.fix = fix
        }
        enum CodingKeys: String, CodingKey { case id, label, ok, fix }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            label = c.lenient(String.self, .label) ?? ""
            ok = c.lenient(Bool.self, .ok) ?? false
            fix = c.lenient(String.self, .fix)
        }
    }

    public var step: String
    public var steps: [Step]
    public var cliqHost: String
    public var cliqHosts: [String]
    public var bot: Bot
    public var key: Key
    public var pieces: [Piece]
    public var heardOwner: HeardOwner?
    public var owner: Owner?
    public var ponds: [Pond]
    public var status: [Status]
    public var busy: String?
    public var error: String?

    public init(step: String = "start", steps: [Step] = [], cliqHost: String = "", cliqHosts: [String] = [], bot: Bot = Bot(),
                key: Key = Key(), pieces: [Piece] = [], heardOwner: HeardOwner? = nil, owner: Owner? = nil, ponds: [Pond] = [],
                status: [Status] = [], busy: String? = nil, error: String? = nil) {
        self.step = step; self.steps = steps; self.cliqHost = cliqHost; self.cliqHosts = cliqHosts; self.bot = bot
        self.key = key; self.pieces = pieces; self.heardOwner = heardOwner; self.owner = owner; self.ponds = ponds
        self.status = status; self.busy = busy; self.error = error
    }

    enum CodingKeys: String, CodingKey {
        case step, steps, cliqHost, cliqHosts, bot, key, pieces, heardOwner, owner, ponds, status, busy, error
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        step = c.lenient(String.self, .step) ?? "start"
        steps = (c.lenient([Failable<Step>].self, .steps) ?? []).compactMap(\.value)
        cliqHost = c.lenient(String.self, .cliqHost) ?? ""
        cliqHosts = c.lenient([String].self, .cliqHosts) ?? []
        bot = c.lenient(Bot.self, .bot) ?? Bot()
        key = c.lenient(Key.self, .key) ?? Key()
        pieces = (c.lenient([Failable<Piece>].self, .pieces) ?? []).compactMap(\.value)
        heardOwner = c.lenient(HeardOwner.self, .heardOwner)
        owner = c.lenient(Owner.self, .owner)
        ponds = (c.lenient([Failable<Pond>].self, .ponds) ?? []).compactMap(\.value)
        status = (c.lenient([Failable<Status>].self, .status) ?? []).compactMap(\.value)
        busy = c.lenient(String.self, .busy)
        error = c.lenient(String.self, .error)
    }
}

/// What the page needs that is only arithmetic on the daemon's answer (no setup decisions: the daemon says which
/// step is current and which are done).
public enum CliqWizardPage {
    /// The step shown: the one the person clicked, else the daemon's.
    public static func current(_ view: CliqWizardView, picked: String?) -> String {
        if let picked, view.steps.contains(where: { $0.id == picked }) { return picked }
        return view.step
    }

    public static func index(of id: String, in view: CliqWizardView) -> Int? { view.steps.firstIndex { $0.id == id } }

    public static func next(after id: String, in view: CliqWizardView) -> String? {
        guard let i = index(of: id, in: view), i + 1 < view.steps.count else { return nil }
        return view.steps[i + 1].id
    }

    public static func previous(before id: String, in view: CliqWizardView) -> String? {
        guard let i = index(of: id, in: view), i > 0 else { return nil }
        return view.steps[i - 1].id
    }

    /// Next unlocks when the daemon says the step is done (an optional step never blocks).
    public static func canAdvance(from id: String, in view: CliqWizardView) -> Bool {
        guard let s = view.steps.first(where: { $0.id == id }) else { return false }
        return s.done || s.optional
    }

    /// The participation piece ticks only once the bot joins a channel (step 6), so it never gates the code step.
    public static func gates(_ piece: CliqWizardView.Piece) -> Bool { piece.id != "participation" }

    public static let participationHint = "Ticks when the bot joins a channel (step 6)"

    public static func piecesToGo(_ view: CliqWizardView) -> Int { view.pieces.filter { gates($0) && !$0.heard }.count }

    /// "Next" or "Next (3 to go)" on the code step; "Done" on the Ponds step.
    public static func nextLabel(for id: String, in view: CliqWizardView) -> String {
        if id == "ponds" { return "Done" }
        guard id == "code" else { return "Next" }
        let n = piecesToGo(view)
        return n > 0 ? "Next (\(n) to go)" : "Next"
    }

    /// Cliq opens only from an http(s) link; anything else the daemon sends is shown as text.
    public static func link(_ s: String) -> URL? {
        guard let u = URL(string: s), let scheme = u.scheme?.lowercased(), scheme == "https" || scheme == "http", u.host != nil else { return nil }
        return u
    }

    /// Two letters for the avatar circle.
    public static func initials(_ name: String) -> String {
        let letters = name.split(separator: " ").prefix(2).compactMap { $0.first }
        return letters.isEmpty ? "?" : String(letters).uppercased()
    }

    /// The scopes as one paste for Cliq's Scopes box.
    public static func scopesText(_ scopes: [String]) -> String { scopes.joined(separator: ",") }

    /// A Pond with its channel made but the bot not yet in it.
    public static func needsBot(_ p: CliqWizardView.Pond) -> Bool { p.linked && !p.botInChannel }
}
