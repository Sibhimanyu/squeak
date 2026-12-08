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

    /// A name and a value, each with its own Copy (a function's name and type).
    public struct Field: Decodable, Sendable, Equatable, Identifiable {
        public var label: String
        public var value: String
        public var id: String { label }
        public init(label: String, value: String) { self.label = label; self.value = value }
        enum CodingKeys: String, CodingKey { case label, value }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            label = c.lenient(String.self, .label) ?? ""
            value = c.lenient(String.self, .value) ?? ""
        }
    }

    public struct Piece: Decodable, Sendable, Equatable, Identifiable, CustomStringConvertible {
        public var id: String
        public var title: String
        public var `where`: String
        /// The way to the place in Cliq, one crumb each.
        public var crumbs: [String]
        /// One sentence: what to do with the code.
        public var lede: String
        /// A sentence under the crumbs.
        public var caption: String
        /// Contains the secret. Never log it.
        public var code: String
        /// The real line count of `code`.
        public var lines: Int
        public var fields: [Field]
        /// What ticks this piece.
        public var tick: String
        /// What the green check says.
        public var heardText: String
        /// The Participation handler: the person may go on before it ticks.
        public var optional: Bool
        public var heard: Bool
        public var heardAt: String?
        public var description: String { "Piece(\(id), heard: \(heard))" }
        public init(id: String, title: String, where place: String = "", crumbs: [String] = [], lede: String = "", caption: String = "",
                    code: String = "", lines: Int = 0, fields: [Field] = [], tick: String = "", heardText: String = "",
                    optional: Bool = false, heard: Bool = false, heardAt: String? = nil) {
            self.id = id; self.title = title; self.where = place; self.crumbs = crumbs; self.lede = lede; self.caption = caption
            self.code = code; self.lines = lines; self.fields = fields; self.tick = tick; self.heardText = heardText
            self.optional = optional; self.heard = heard; self.heardAt = heardAt
        }
        enum CodingKeys: String, CodingKey {
            case id, title, `where`, crumbs, lede, caption, code, lines, fields, tick, heardText, optional, heard, heardAt
        }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            title = c.lenient(String.self, .title) ?? ""
            `where` = c.lenient(String.self, .where) ?? ""
            crumbs = c.lenient([String].self, .crumbs) ?? []
            lede = c.lenient(String.self, .lede) ?? ""
            caption = c.lenient(String.self, .caption) ?? ""
            code = c.lenient(String.self, .code) ?? ""
            lines = c.lenient(Int.self, .lines) ?? 0
            fields = (c.lenient([Failable<Field>].self, .fields) ?? []).compactMap(\.value)
            tick = c.lenient(String.self, .tick) ?? ""
            heardText = c.lenient(String.self, .heardText) ?? ""
            optional = c.lenient(Bool.self, .optional) ?? false
            heard = c.lenient(Bool.self, .heard) ?? false
            heardAt = c.lenient(String.self, .heardAt)
        }
    }

    /// The squeakmirror connection as the daemon checked it (a real `ping` through the Incoming webhook handler).
    public struct ConnectionCheck: Decodable, Sendable, Equatable {
        public var verified: Bool
        public var checkedAt: String?
        public var error: String?
        /// The Incoming webhook handler is not pasted yet, so there is nothing to ask: the code step verifies it.
        public var waitingForCode: Bool
        public init(verified: Bool = false, checkedAt: String? = nil, error: String? = nil, waitingForCode: Bool = false) {
            self.verified = verified; self.checkedAt = checkedAt; self.error = error; self.waitingForCode = waitingForCode
        }
        enum CodingKeys: String, CodingKey { case verified, checkedAt, error, waitingForCode }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            verified = c.lenient(Bool.self, .verified) ?? false
            checkedAt = c.lenient(String.self, .checkedAt)
            error = c.lenient(String.self, .error)
            waitingForCode = c.lenient(Bool.self, .waitingForCode) ?? false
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
        /// One sentence under the label.
        public var detail: String
        public var ok: Bool
        public var fix: String?
        public init(id: String, label: String, detail: String = "", ok: Bool, fix: String? = nil) {
            self.id = id; self.label = label; self.detail = detail; self.ok = ok; self.fix = fix
        }
        enum CodingKeys: String, CodingKey { case id, label, detail, ok, fix }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = c.lenient(String.self, .id) ?? ""
            label = c.lenient(String.self, .label) ?? ""
            detail = c.lenient(String.self, .detail) ?? ""
            ok = c.lenient(Bool.self, .ok) ?? false
            fix = c.lenient(String.self, .fix)
        }
    }

    /// The first step the daemon says is not done ("done" when all are).
    public var step: String
    /// Index into `pieces` of the first piece to do.
    public var piece: Int
    public var steps: [Step]
    public var cliqHost: String
    public var cliqHosts: [String]
    public var bot: Bot
    public var key: Key
    public var connection: ConnectionCheck
    public var pieces: [Piece]
    public var heardOwner: HeardOwner?
    public var owner: Owner?
    public var ponds: [Pond]
    public var status: [Status]
    public var busy: String?
    public var error: String?

    public init(step: String = "welcome", piece: Int = 0, steps: [Step] = [], cliqHost: String = "", cliqHosts: [String] = [], bot: Bot = Bot(),
                key: Key = Key(), connection: ConnectionCheck = ConnectionCheck(), pieces: [Piece] = [], heardOwner: HeardOwner? = nil,
                owner: Owner? = nil, ponds: [Pond] = [], status: [Status] = [], busy: String? = nil, error: String? = nil) {
        self.step = step; self.piece = piece; self.steps = steps; self.cliqHost = cliqHost; self.cliqHosts = cliqHosts; self.bot = bot
        self.key = key; self.connection = connection; self.pieces = pieces; self.heardOwner = heardOwner; self.owner = owner; self.ponds = ponds
        self.status = status; self.busy = busy; self.error = error
    }

    enum CodingKeys: String, CodingKey {
        case step, piece, steps, cliqHost, cliqHosts, bot, key, connection, pieces, heardOwner, owner, ponds, status, busy, error
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        step = c.lenient(String.self, .step) ?? "welcome"
        piece = c.lenient(Int.self, .piece) ?? 0
        steps = (c.lenient([Failable<Step>].self, .steps) ?? []).compactMap(\.value)
        cliqHost = c.lenient(String.self, .cliqHost) ?? ""
        cliqHosts = c.lenient([String].self, .cliqHosts) ?? []
        bot = c.lenient(Bot.self, .bot) ?? Bot()
        key = c.lenient(Key.self, .key) ?? Key()
        connection = c.lenient(ConnectionCheck.self, .connection) ?? ConnectionCheck()
        pieces = (c.lenient([Failable<Piece>].self, .pieces) ?? []).compactMap(\.value)
        heardOwner = c.lenient(HeardOwner.self, .heardOwner)
        owner = c.lenient(Owner.self, .owner)
        ponds = (c.lenient([Failable<Pond>].self, .ponds) ?? []).compactMap(\.value)
        status = (c.lenient([Failable<Status>].self, .status) ?? []).compactMap(\.value)
        busy = c.lenient(String.self, .busy)
        error = c.lenient(String.self, .error)
    }
}

/// Where the person is looking: a step, and which piece when the step is the handlers.
public struct CliqWizardPosition: Equatable, Sendable {
    public var step: String
    public var piece: Int
    public init(step: String, piece: Int = 0) { self.step = step; self.piece = piece }
}

/// What the page needs that is only arithmetic on the daemon's answer (no setup decisions: the daemon says which
/// step is current and which are done). The person moves between steps on this side (Back, Continue); the daemon's
/// `step` is the furthest they may go.
public enum CliqWizardPage {
    public static let codeStep = "code"

    /// Where the page opens: the daemon's first step to do.
    public static func start(_ view: CliqWizardView) -> CliqWizardPosition {
        CliqWizardPosition(step: view.step, piece: min(max(view.piece, 0), max(view.pieces.count - 1, 0)))
    }

    public static func index(of id: String, in view: CliqWizardView) -> Int? { view.steps.firstIndex { $0.id == id } }

    /// "Step 5 of 9".
    public static func stepLabel(_ position: CliqWizardPosition, in view: CliqWizardView) -> String {
        "Step \((index(of: position.step, in: view) ?? 0) + 1) of \(max(view.steps.count, 1))"
    }

    /// The thin bar: how far through the steps (the handlers count by piece), never empty, full on Done.
    public static func progress(_ position: CliqWizardPosition, in view: CliqWizardView) -> Double {
        guard let i = index(of: position.step, in: view), !view.steps.isEmpty else { return 0.06 }
        if i == view.steps.count - 1 { return 1 }
        let inner = position.step == codeStep && !view.pieces.isEmpty ? Double(position.piece) / Double(view.pieces.count) : 0
        return max(0.06, (Double(i) + inner) / Double(view.steps.count))
    }

    /// One Continue forward: the next piece inside the handlers, else the next step.
    public static func next(_ position: CliqWizardPosition, in view: CliqWizardView) -> CliqWizardPosition? {
        if position.step == codeStep, position.piece + 1 < view.pieces.count {
            return CliqWizardPosition(step: codeStep, piece: position.piece + 1)
        }
        guard let i = index(of: position.step, in: view), i + 1 < view.steps.count else { return nil }
        return CliqWizardPosition(step: view.steps[i + 1].id)
    }

    /// One Back: the previous piece inside the handlers, else the previous step (the last piece when that is the handlers).
    public static func previous(_ position: CliqWizardPosition, in view: CliqWizardView) -> CliqWizardPosition? {
        if position.step == codeStep, position.piece > 0 {
            return CliqWizardPosition(step: codeStep, piece: position.piece - 1)
        }
        guard let i = index(of: position.step, in: view), i > 0 else { return nil }
        let id = view.steps[i - 1].id
        return CliqWizardPosition(step: id, piece: id == codeStep ? max(view.pieces.count - 1, 0) : 0)
    }

    /// The person never goes past the daemon's step: a position beyond it comes back to it.
    public static func clamped(_ position: CliqWizardPosition, in view: CliqWizardView) -> CliqWizardPosition {
        guard let here = index(of: position.step, in: view), let limit = index(of: view.step, in: view) else { return start(view) }
        if here > limit { return start(view) }
        if here == limit, position.step == codeStep, position.piece > view.piece { return start(view) }
        return CliqWizardPosition(step: position.step, piece: min(max(position.piece, 0), max(view.pieces.count - 1, 0)))
    }

    /// The Participation handler ticks only once the bot joins a channel, so it never gates the handlers.
    public static func gates(_ piece: CliqWizardView.Piece) -> Bool { !piece.optional }

    /// Whether Continue is on. The daemon decides what is done; only the connection (go on and check later) and a
    /// piece that cannot tick yet are let through.
    public static func canContinue(_ position: CliqWizardPosition, in view: CliqWizardView) -> Bool {
        switch position.step {
        case "connection": return true
        case codeStep:
            guard view.pieces.indices.contains(position.piece) else { return false }
            let piece = view.pieces[position.piece]
            return piece.heard || piece.optional
        case "welcome", "cliq", "bot", "botSettings": return true
        default: return view.steps.first { $0.id == position.step }?.done ?? false
        }
    }

    /// The piece on screen (nil when the daemon sent none).
    public static func piece(at position: CliqWizardPosition, in view: CliqWizardView) -> CliqWizardView.Piece? {
        view.pieces.indices.contains(position.piece) ? view.pieces[position.piece] : nil
    }

    /// A bot's unique name as Cliq takes it; the daemon checks it again.
    public static func validUniqueName(_ name: String) -> Bool {
        !name.isEmpty && name.count <= 50 && name.allSatisfy { $0.isASCII && ($0.isLowercase || $0.isNumber) }
    }

    /// The region named beside each data centre.
    public static func region(_ host: String) -> String {
        switch host {
        case "cliq.zoho.com": "United States"
        case "cliq.zoho.in": "India"
        case "cliq.zoho.eu": "Europe"
        case "cliq.zoho.com.au": "Australia"
        case "cliq.zoho.jp": "Japan"
        case "cliq.zoho.ca": "Canada"
        case "cliq.zoho.sa": "Saudi Arabia"
        case "cliq.zoho.uk": "United Kingdom"
        default: ""
        }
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

    /// "Handler code · 84 lines".
    public static func linesText(_ lines: Int) -> String { lines == 1 ? "1 line" : "\(lines) lines" }

    // MARK: Removing Zoho Cliq (Settings › Extensions)

    public static let removeMessage =
        "Squeak stops posting to Cliq. Your Cliq channels stay. You'll need to set it up again."
}
