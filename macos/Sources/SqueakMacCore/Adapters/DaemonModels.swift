import Foundation

extension KeyedDecodingContainer {
    /// Decodes a field, treating a missing key or a wrong type as nil.
    func lenient<T: Decodable>(_ type: T.Type, _ key: Key) -> T? {
        (try? decodeIfPresent(type, forKey: key)) ?? nil
    }
}

struct Failable<T: Decodable>: Decodable {
    let value: T?
    init(from decoder: Decoder) throws { value = try? T(from: decoder) }
}

enum DaemonDate {
    static func parse(_ s: String) -> Date? {
        if let d = try? Date(s, strategy: .iso8601) { return d }
        let frac = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
        return try? Date(s, strategy: frac)
    }
}

/// One add-on with an icon on the Pond rail, as `/state.railAddons` lists it. The daemon decides which add-ons show and for which Ponds.
public struct DaemonRailAddon: Decodable, Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    /// The add-on's one-time setup is finished (false still shows the icon; its popout offers to finish setup).
    public var ready: Bool
    /// Only these Pond ids; nil means every Pond.
    public var ponds: [String]?

    public init(id: String, title: String, ready: Bool = false, ponds: [String]? = nil) {
        self.id = id; self.title = title; self.ready = ready; self.ponds = ponds
    }

    enum CodingKeys: String, CodingKey { case id, title, ready, ponds }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let id = c.lenient(String.self, .id), !id.isEmpty else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "an add-on has an id")
        }
        self.id = id
        title = c.lenient(String.self, .title) ?? id
        ready = c.lenient(Bool.self, .ready) ?? false
        ponds = c.lenient([String].self, .ponds)
    }

    /// The tool ids this Pond's rail draws after its own tools, in the daemon's order.
    public static func ids(_ addons: [DaemonRailAddon], pondId: String?) -> [String] {
        addons.filter { a in a.ponds.map { list in pondId.map(list.contains) ?? false } ?? true }.map(\.id)
    }
}

/// One session as `/state` reports it. Everything but `key` is optional.
public struct DaemonSession: Decodable, Sendable, Equatable {
    public var key: String
    public var agent: String?
    public var origin: String?
    public var originLabel: String?
    public var source: String?
    public var state: String?
    public var title: String?
    public var repoName: String?
    public var branch: String?
    public var cwd: String?
    /// The pond the daemon placed this chat in (its directory id); nil = Other, or the daemon placed it nowhere.
    public var pondId: String?
    /// The duck this chat belongs to (daemon with `ducksOwnBranch`); nil otherwise.
    public var duckId: String?
    public var lastActivityAt: Date?
    public var contextPercent: Double?
    public var alive: Bool?
    public var hostSessionId: String?
    public var hostWorkspaceId: String?
    public var replyTarget: String?
    public var distinctTitle: String?
    /// The estimated cost of the whole session so far, when the model is priced.
    public var costUsd: Double?
    /// The question a finished session's last message closes on ("Want me to open a PR?"). Present means the
    /// agent waits on an answer: the daemon counts it as needing you, and so does this app. Nil when the daemon sends none.
    public var asks: String?
    /// What the chat runs, named by the daemon ("Opus 5.5 · 1M", "Extra high"), and as Conductor stores it
    /// (`opus-5-5-1m`, `xhigh`) for the model picker. Nil when the daemon sends none or a terminal agent.
    public var model: String?
    public var effort: String?
    public var fast: Bool?
    public var modelId: String?
    public var effortId: String?
    /// Working with no word from the model for long enough that it seems stuck. Nil otherwise.
    public var stalled: DaemonStall?
    /// Repeating the same failing step again and again (the daemon's `looping`). Nil otherwise or when the daemon sends none.
    public var looping: DaemonLoop?
    /// The daemon's one rule for this chat's status (`chatStatus`); the daemon sends it on every row.
    public var chatStatus: ChatStatus
    /// A host chat whose own turn ended while background work runs (the quiet loader). Nil when the daemon sends none.
    public var hostWaiting: Bool?
    /// Background helpers; nil when the daemon sends none.
    public var ducklings: DucklingSet?
    /// When the person archived this thread in Squeak (the daemon's `archived-sessions.json`); nil for a thread in the
    /// lists and when the daemon sends none.
    public var archivedAt: Date?

    enum CodingKeys: String, CodingKey {
        case archivedAt, archived
        case key, agent, origin, originLabel, source, state, title, repoName, branch, cwd, pondId, duckId
        case lastActivityAt, contextPercent, alive, hostSessionId, hostWorkspaceId
        // The pre-rename wire keys, still decoded for one release (06.2): the daemon says these today.
        case oldSessionId = "conductorSessionId", oldWorkspaceId = "conductorWorkspaceId", oldWaiting = "conductorWaiting"
        case replyTarget, distinctTitle, costUsd, asks
        case model, effort, fast, modelId, effortId, stalled, looping, hostWaiting, ducklings, chatStatus
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        key = try c.decode(String.self, forKey: .key)
        agent = c.lenient(String.self, .agent)
        origin = c.lenient(String.self, .origin)
        originLabel = c.lenient(String.self, .originLabel)
        source = c.lenient(String.self, .source)
        state = c.lenient(String.self, .state)
        title = c.lenient(String.self, .title)
        repoName = c.lenient(String.self, .repoName)
        branch = c.lenient(String.self, .branch)
        cwd = c.lenient(String.self, .cwd)
        pondId = c.lenient(String.self, .pondId)
        duckId = c.lenient(String.self, .duckId)
        if let s = c.lenient(String.self, .lastActivityAt) {
            lastActivityAt = DaemonDate.parse(s)
        } else if let n = c.lenient(Double.self, .lastActivityAt) {
            lastActivityAt = Date(timeIntervalSince1970: n > 10_000_000_000 ? n / 1000 : n)
        }
        contextPercent = c.lenient(Double.self, .contextPercent)
        alive = c.lenient(Bool.self, .alive)
        hostSessionId = c.lenient(String.self, .hostSessionId) ?? c.lenient(String.self, .oldSessionId)
        hostWorkspaceId = c.lenient(String.self, .hostWorkspaceId) ?? c.lenient(String.self, .oldWorkspaceId)
        replyTarget = c.lenient(String.self, .replyTarget)
        distinctTitle = c.lenient(String.self, .distinctTitle)
        costUsd = c.lenient(Double.self, .costUsd)
        asks = DaemonSession.cleaned(c.lenient(String.self, .asks))
        model = DaemonSession.cleaned(c.lenient(String.self, .model))
        effort = DaemonSession.cleaned(c.lenient(String.self, .effort))
        fast = c.lenient(Bool.self, .fast)
        modelId = DaemonSession.cleaned(c.lenient(String.self, .modelId))
        effortId = DaemonSession.cleaned(c.lenient(String.self, .effortId))
        stalled = c.lenient(DaemonStall.self, .stalled)
        if c.lenient(Bool.self, .archived) == true { archivedAt = c.lenient(String.self, .archivedAt).flatMap(DaemonDate.parse) ?? Date(timeIntervalSince1970: 0) }
        looping = c.lenient(DaemonLoop.self, .looping)
        chatStatus = try c.decode(ChatStatus.self, forKey: .chatStatus)
        hostWaiting = c.lenient(Bool.self, .hostWaiting) ?? c.lenient(Bool.self, .oldWaiting)
        ducklings = c.lenient(DucklingSet.self, .ducklings)
    }

    private static func cleaned(_ s: String?) -> String? {
        guard let s = s?.trimmingCharacters(in: .whitespacesAndNewlines), !s.isEmpty else { return nil }
        return s
    }

    public init(key: String, chatStatus: ChatStatus = .unruled) { self.key = key; self.chatStatus = chatStatus }
}

/// What a stuck chat waits on (`model` or `api`) and since when.
public struct DaemonStall: Decodable, Sendable, Equatable {
    public var on: String
    public var since: Date?
    public init(on: String, since: Date?) { self.on = on; self.since = since }
    enum CodingKeys: String, CodingKey { case on, since }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        on = c.lenient(String.self, .on) ?? "model"
        since = c.lenient(String.self, .since).flatMap(DaemonDate.parse)
    }

    /// "No response from the model for 14 min", the radar's words.
    public func line(now: Date = Date()) -> String {
        let minutes = since.map { max(1, Int(now.timeIntervalSince($0) / 60)) }
        let age = minutes.map { $0 >= 60 ? "\($0 / 60) h \($0 % 60) min" : "\($0) min" } ?? "a while"
        return on == "api" ? "Retrying API errors for \(age)" : "No response from the model for \(age)"
    }
}

/// A step the agent (or a duckling) keeps repeating while it keeps failing: its plain label and how many times.
public struct DaemonLoop: Codable, Sendable, Hashable {
    public var label: String
    public var count: Int
    public var duckling: Bool
    public init(label: String, count: Int, duckling: Bool = false) { self.label = label; self.count = count; self.duckling = duckling }
    enum CodingKeys: String, CodingKey { case label, count, duckling }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        label = c.lenient(String.self, .label) ?? "a step"
        count = c.lenient(Int.self, .count) ?? 3
        duckling = c.lenient(Bool.self, .duckling) ?? false
    }

    /// "Run npm test failed 4 times in a row", the card's words.
    public var line: String {
        "\(duckling ? "A duckling's " : "")\(label) failed \(count) times in a row"
    }
}

/// One subagent or background shell of a working Claude chat (the activity route's `background`).
public struct DaemonBackgroundTask: Decodable, Sendable, Equatable, Identifiable {
    public var id: String
    /// "agent" or "shell".
    public var kind: String
    public var label: String
    /// "running", "done", "failed" or "stopped".
    public var status: String
    public var startedAt: Date?
    public var endedAt: Date?
    public var summary: String?
    /// The subagent's own id and whether its transcript can be read now; absent when the daemon sends none.
    public var agentId: String?
    public var hasSteps: Bool?
    public init(id: String, kind: String, label: String, status: String, startedAt: Date? = nil, endedAt: Date? = nil, summary: String? = nil,
                agentId: String? = nil, hasSteps: Bool? = nil) {
        self.id = id; self.kind = kind; self.label = label; self.status = status
        self.startedAt = startedAt; self.endedAt = endedAt; self.summary = summary
        self.agentId = agentId; self.hasSteps = hasSteps
    }
    enum CodingKeys: String, CodingKey { case id, kind, label, status, startedAt, endedAt, summary, agentId, hasSteps }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = c.lenient(String.self, .id) ?? UUID().uuidString
        kind = c.lenient(String.self, .kind) ?? "agent"
        label = c.lenient(String.self, .label) ?? ""
        status = c.lenient(String.self, .status) ?? "running"
        startedAt = c.lenient(String.self, .startedAt).flatMap(DaemonDate.parse)
        endedAt = c.lenient(String.self, .endedAt).flatMap(DaemonDate.parse)
        summary = c.lenient(String.self, .summary)
        agentId = c.lenient(String.self, .agentId)
        hasSteps = c.lenient(Bool.self, .hasSteps)
    }

    /// An agent whose steps the daemon can read: the row opens to them. Shells never do.
    public var canShowSteps: Bool { kind == "agent" && hasSteps == true && SubagentFeedPresentation.isValidTaskId(id) }

    /// "4 min" so far, or how long it ran.
    public func duration(now: Date = Date()) -> String? {
        guard let startedAt else { return nil }
        let seconds = max(0, Int((endedAt ?? now).timeIntervalSince(startedAt)))
        if seconds < 60 { return "\(seconds) s" }
        let minutes = seconds / 60
        return minutes >= 60 ? "\(minutes / 60) h \(minutes % 60) min" : "\(minutes) min"
    }
}

/// The models `GET /control/models` lists, skipping any this app cannot read.
public struct DaemonChatModels: Decodable, Sendable {
    public var models: [DaemonChatModel]
    enum CodingKeys: String, CodingKey { case models }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        models = (c.lenient([Failable<DaemonChatModel>].self, .models) ?? []).compactMap(\.value)
    }
}

/// A model Conductor's picker offers (`GET /control/models`).
public struct DaemonChatModel: Decodable, Sendable, Equatable, Identifiable {
    public var id: String
    public var agent: String
    public var label: String
    public var levels: [String]
    public var defaultLevel: String?
    public init(id: String, agent: String, label: String, levels: [String], defaultLevel: String? = nil) {
        self.id = id; self.agent = agent; self.label = label; self.levels = levels; self.defaultLevel = defaultLevel
    }

    /// "low" is "Low", "xhigh" is "Extra high".
    public static func levelName(_ level: String) -> String {
        level == "xhigh" ? "Extra high" : level.prefix(1).uppercased() + level.dropFirst()
    }
}

/// A repository a new workspace can be made in (`GET /control/workspace-repos`).
public struct DaemonRepo: Decodable, Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public init(id: String, name: String) { self.id = id; self.name = name }
}

/// Claude Code's plan limits as `/state` reports them (`claudeLimits`).
struct DaemonClaudeLimits: Decodable, Equatable {
    struct Window: Decodable, Equatable {
        var utilization: Double
        var resetsAt: String
    }
    var fiveHour: Window?
    var sevenDay: Window?
    var observedAt: String?

    var usage: ProviderUsage {
        func window(_ w: Window?) -> UsageWindow? {
            w.map { UsageWindow(usedPercent: min(max($0.utilization, 0), 1) * 100, resetsAt: DaemonDate.parse($0.resetsAt)) }
        }
        return ProviderUsage(fiveHour: window(fiveHour), longWindow: window(sevenDay), observedAt: observedAt.flatMap(DaemonDate.parse))
    }
}

/// Codex's account quota as `/state` reports it (`codexUsage`).
struct DaemonCodexUsage: Decodable, Equatable {
    struct Window: Decodable, Equatable {
        var usedPercent: Double
        var resetsAt: String
    }
    var primary: Window?
    var secondary: Window?
    var observedAt: String?

    var usage: ProviderUsage {
        func window(_ w: Window?) -> UsageWindow? {
            w.map { UsageWindow(usedPercent: min(max($0.usedPercent, 0), 100), resetsAt: DaemonDate.parse($0.resetsAt)) }
        }
        return ProviderUsage(fiveHour: window(primary), longWindow: window(secondary), observedAt: observedAt.flatMap(DaemonDate.parse))
    }
}

/// The Mac's awake session as `/state` reports it (`awake`): absent when none runs.
public struct DaemonAwake: Decodable, Sendable, Equatable {
    public var until: Date?
    public var lid: Bool
    /// "off", "starting", "on" or "failed" for a lid-closed session; nil from a daemon that does not say.
    public var lidStatus: String?
    /// Why a lid-closed session did not turn on, in the daemon's words.
    public var lidProblem: String?
    /// Squeak turned Low Power Mode on for this session (a safety rule).
    public var lowPower: Bool
    /// Why a safety rule is acting now ("Battery at 38%"); nil when none is.
    public var safety: String?
    enum CodingKeys: String, CodingKey { case until, lid, lidStatus, lidProblem, lowPower, safety }
    public init(until: Date?, lid: Bool = false, lidStatus: String? = nil, lidProblem: String? = nil,
                lowPower: Bool = false, safety: String? = nil) {
        self.until = until; self.lid = lid; self.lidStatus = lidStatus; self.lidProblem = lidProblem
        self.lowPower = lowPower; self.safety = safety
    }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        until = c.lenient(String.self, .until).flatMap(DaemonDate.parse)
        lid = c.lenient(Bool.self, .lid) ?? false
        lidStatus = c.lenient(String.self, .lidStatus)
        lidProblem = c.lenient(String.self, .lidProblem)
        lowPower = c.lenient(Bool.self, .lowPower) ?? false
        safety = c.lenient(String.self, .safety)
    }
}

/// What a closed lid does during a lid-closed session (`awakeLidActions`).
public struct DaemonLidActions: Decodable, Sendable, Equatable {
    public var displayOff: Bool
    public var mute: Bool
    public var lowPower: Bool
    public var freezeApps: Bool
    public init(displayOff: Bool = true, mute: Bool = true, lowPower: Bool = true, freezeApps: Bool = false) {
        self.displayOff = displayOff; self.mute = mute; self.lowPower = lowPower; self.freezeApps = freezeApps
    }
    enum CodingKeys: String, CodingKey { case displayOff, mute, lowPower, freezeApps }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let d = DaemonLidActions()
        displayOff = c.lenient(Bool.self, .displayOff) ?? d.displayOff
        mute = c.lenient(Bool.self, .mute) ?? d.mute
        lowPower = c.lenient(Bool.self, .lowPower) ?? d.lowPower
        freezeApps = c.lenient(Bool.self, .freezeApps) ?? d.freezeApps
    }
}

/// What a running session does while the lid is open (`awakeOpenActions`). All off by default.
public struct DaemonOpenActions: Decodable, Sendable, Equatable {
    public var screenOn: Bool
    public var mute: Bool
    public var lowPower: Bool
    public var freezeApps: Bool
    public init(screenOn: Bool = false, mute: Bool = false, lowPower: Bool = false, freezeApps: Bool = false) {
        self.screenOn = screenOn; self.mute = mute; self.lowPower = lowPower; self.freezeApps = freezeApps
    }
    enum CodingKeys: String, CodingKey { case screenOn, mute, lowPower, freezeApps }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        screenOn = c.lenient(Bool.self, .screenOn) ?? false
        mute = c.lenient(Bool.self, .mute) ?? false
        lowPower = c.lenient(Bool.self, .lowPower) ?? false
        freezeApps = c.lenient(Bool.self, .freezeApps) ?? false
    }
}

/// The safety rules as the daemon applies them (`awakeRules`): the effective floors, never numbers a surface picks.
public struct DaemonAwakeRules: Decodable, Sendable, Equatable {
    /// On battery at or below this percent: Low Power Mode.
    public var lowPowerPercent: Int
    /// On battery at or below this percent: the session ends.
    public var endPercent: Int
    /// Heat acts too: running hot turns Low Power Mode on, critically hot ends the session.
    public var heat: Bool
    public init(lowPowerPercent: Int, endPercent: Int, heat: Bool = true) {
        self.lowPowerPercent = lowPowerPercent; self.endPercent = endPercent; self.heat = heat
    }
    enum CodingKeys: String, CodingKey { case lowPowerPercent, endPercent, heat }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        lowPowerPercent = c.lenient(Int.self, .lowPowerPercent) ?? 40
        endPercent = c.lenient(Int.self, .endPercent) ?? 10
        heat = c.lenient(Bool.self, .heat) ?? true
    }
}

/// How the last session ended (`awakeLastEnd`): "ended", "expired", "replaced", "battery" or "heat".
public struct DaemonAwakeEnd: Decodable, Sendable, Equatable {
    public var reason: String
    public var at: Date?
    public var why: String?
    enum CodingKeys: String, CodingKey { case reason, at, why }
    public init(reason: String, at: Date? = nil, why: String? = nil) { self.reason = reason; self.at = at; self.why = why }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        reason = c.lenient(String.self, .reason) ?? "ended"
        at = c.lenient(String.self, .at).flatMap(DaemonDate.parse)
        why = c.lenient(String.self, .why)
    }
}

/// Hotspot failover as `/state` reports it (`hotspot`); never the password.
public struct DaemonHotspot: Decodable, Sendable, Equatable {
    public var configured: Bool
    public var ssid: String?
    public var enabled: Bool
    public var onHotspot: Bool
    /// The daemon's note on its last switch ("Joined Sibhi's iPhone"), and whether it worked.
    public var lastNote: String?
    public var lastOk: Bool?
    public init(configured: Bool, ssid: String?, enabled: Bool, onHotspot: Bool, lastNote: String? = nil, lastOk: Bool? = nil) {
        self.configured = configured; self.ssid = ssid; self.enabled = enabled; self.onHotspot = onHotspot
        self.lastNote = lastNote; self.lastOk = lastOk
    }
    enum CodingKeys: String, CodingKey { case configured, ssid, enabled, onHotspot, last }
    struct Last: Decodable { var note: String?; var ok: Bool? }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        configured = c.lenient(Bool.self, .configured) ?? false
        ssid = c.lenient(String.self, .ssid)
        enabled = c.lenient(Bool.self, .enabled) ?? false
        onHotspot = c.lenient(Bool.self, .onHotspot) ?? false
        let last = c.lenient(Last.self, .last)
        lastNote = last?.note; lastOk = last?.ok
    }
}

/// Heat as `/state` reports it (`heat`, src/fleet/heat.ts): temperatures, fans, and what Squeak is
/// doing about them. Every field optional on the wire; the daemon sends only what it knows.
public struct DaemonHeat: Decodable, Sendable, Equatable {
    /// "ok", "warm" or "hot".
    public var level: String
    public var die: Int?
    public var battery: Int?
    public var fansRpm: [Int]
    public var fansMax: Bool
    /// The root-owned fan helper and its rule are installed.
    public var fanControl: Bool
    public var slowed: Int
    public var why: String?
    public init(level: String = "ok", die: Int? = nil, battery: Int? = nil, fansRpm: [Int] = [], fansMax: Bool = false,
                fanControl: Bool = false, slowed: Int = 0, why: String? = nil) {
        self.level = level; self.die = die; self.battery = battery; self.fansRpm = fansRpm; self.fansMax = fansMax
        self.fanControl = fanControl; self.slowed = slowed; self.why = why
    }
    enum CodingKeys: String, CodingKey { case level, die, battery, fansRpm, fansMax, fanControl, slowed, why }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        level = c.lenient(String.self, .level) ?? "ok"
        die = c.lenient(Int.self, .die)
        battery = c.lenient(Int.self, .battery)
        fansRpm = c.lenient([Int].self, .fansRpm) ?? []
        fansMax = c.lenient(Bool.self, .fansMax) ?? false
        fanControl = c.lenient(Bool.self, .fanControl) ?? false
        slowed = c.lenient(Int.self, .slowed) ?? 0
        why = c.lenient(String.self, .why)
    }
}

/// The Mac's energy mode as `/state` reports it (`power`, src/fleet/power-mode.ts); absent on a Mac with none.
public struct DaemonPower: Decodable, Sendable, Equatable {
    /// "auto", "low" or "high": what is in use now.
    public var mode: String?
    /// What was picked on the iPhone.
    public var choice: String?
    public var available: [String]
    /// The rule a pick needs is installed.
    public var ready: Bool
    public var overridden: Bool
    public init(mode: String? = nil, choice: String? = nil, available: [String] = [], ready: Bool = false, overridden: Bool = false) {
        self.mode = mode; self.choice = choice; self.available = available; self.ready = ready; self.overridden = overridden
    }
    enum CodingKeys: String, CodingKey { case mode, choice, available, ready, overridden }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        mode = c.lenient(String.self, .mode)
        choice = c.lenient(String.self, .choice)
        available = c.lenient([String].self, .available) ?? []
        ready = c.lenient(Bool.self, .ready) ?? false
        overridden = c.lenient(Bool.self, .overridden) ?? false
    }

    /// "Automatic", "Low Power" or "High Power".
    public static func title(_ mode: String) -> String {
        switch mode { case "low": "Low Power"; case "high": "High Power"; default: "Automatic" }
    }
}

/// One needs-you notice the daemon decided (`/state.notices`, src/fleet/notice-log.ts). The Mac only shows it.
public struct DaemonNotice: Decodable, Sendable, Equatable {
    /// `sessionKey|kind|since-or-time`: the same on every poll.
    public var id: String
    /// The daemon's fleet key for the chat (`HostSession.key.hostSessionId`).
    public var sessionKey: String
    /// approval, question, plan, looping, stalled, failed or finished; a newer daemon may send another.
    public var kind: String
    public var since: Date?
    /// When the daemon saw the transition; nil when it did not say (such a notice is never shown).
    public var at: Date?

    enum CodingKeys: String, CodingKey { case id, sessionKey, kind, since, at }

    public init(id: String, sessionKey: String, kind: String, since: Date? = nil, at: Date? = nil) {
        self.id = id; self.sessionKey = sessionKey; self.kind = kind; self.since = since; self.at = at
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        sessionKey = try c.decode(String.self, forKey: .sessionKey)
        kind = try c.decode(String.self, forKey: .kind)
        since = c.lenient(String.self, .since).flatMap(DaemonDate.parse)
        at = c.lenient(String.self, .at).flatMap(DaemonDate.parse)
    }
}

public struct DaemonState: Decodable, Sendable, Equatable {
    public var generatedAt: Date?
    /// The daemon's needs-you notices, newest first; nil from a daemon that sends none (older than 01.5a):
    /// the Mac then stays quiet rather than detecting for itself.
    public var notices: [DaemonNotice]?
    public var sessions: [DaemonSession]
    public var claudeUsage: ProviderUsage?
    public var codexUsage: ProviderUsage?
    /// The awake session, when one runs; nil from a daemon without them too.
    public var awake: DaemonAwake?
    /// Whether this daemon offers awake sessions at all (`keepAwake` present).
    public var awakeOffered = false
    /// Whether a lid-closed session can start: the sudoers rule is installed.
    public var awakeLidReady = false
    public var hotspot: DaemonHotspot?
    public var heat: DaemonHeat?
    /// The energy mode and whether its rule is installed; nil when the daemon sends none, or a Mac with none.
    public var power: DaemonPower?
    /// What a closed lid does, whether the lid is closed now, how the last session ended, and a sleep
    /// problem that outlives a session. All optional: the daemon sends each only when it has it.
    public var awakeLidActions: DaemonLidActions?
    /// What a session does with the lid open; nil from a daemon without the two modes.
    public var awakeOpenActions: DaemonOpenActions?
    public var awakeLidClosedNow = false
    public var awakeLastEnd: DaemonAwakeEnd?
    public var awakeSleepProblem: String?
    /// The effective safety floors; nil when the daemon sends none, and surfaces then say 40 and 10.
    public var awakeRules: DaemonAwakeRules?
    /// Picked host workspace ids; nil from a daemon that predates the opt-in host.
    public var hostWorkspaces: [String]?
    /// Helpers running across every session; nil when the daemon sends none.
    public var ducklingsRunning: Int?
    /// Each Pond's Streams, keyed by pond id, in the daemon's order (Main first, then newest activity); empty from a daemon without them.
    public var pondStreams: [String: [PondStream]] = [:]
    /// Each Pond's Memory entries added by Ducks since this person last opened it, keyed by pond id; empty from a daemon without them.
    public var pondMemory: [String: Int] = [:]
    /// The add-ons with an icon on a Pond's rail (`/state.railAddons`), in the daemon's order; empty from a daemon without them.
    public var railAddons: [DaemonRailAddon] = []
    /// What the menu bar popout and the floating duck draw (27.1): Needs you, Ducks working by Pond, Rooms with unread, and
    /// the duck's mood. Nil from a daemon older than 27.1.
    public var deskGlance: DeskGlanceState?
    /// The Figcraft add-on's live renders (the Stage shows one for an open design); nil when the daemon sends none.
    public var figcraft: FigcraftState?
    /// Whether the daemon's hosted cloud is on (`/state.cloud`: `false` when the `cloud` switch is off, an object when it is on).
    /// Off, the Mac hides sign-in, the account, Pond sharing, devices and Cliq setup; it decides nothing else. A daemon that
    /// says nothing is taken as on, as before the switch existed.
    public var cloud = true

    enum CodingKeys: String, CodingKey {
        case cloud, pondStreams, pondMemory, railAddons, deskGlance, figcraft
        case generatedAt, notices, active, others, archived, claudeLimits, codexUsage, awake, keepAwake, awakeLidReady, hotspot, heat, power
        case awakeLidActions, awakeOpenActions, awakeLidClosedNow, awakeLastEnd, awakeSleepProblem, awakeRules, hostWorkspaces, ducklingsRunning
        case oldWorkspaces = "conductorWorkspaces"
    }

    /// Both readings and today's estimated cost, for the usage screens.
    public func usage(now: Date = Date(), calendar: Calendar = .current) -> UsageSnapshot {
        let cost = UsageFormat.cost(of: sessions.map { ($0.lastActivityAt, $0.costUsd) }, now: now, calendar: calendar)
        return UsageSnapshot(
            claude: claudeUsage, codex: codexUsage,
            todayCostUsd: cost.sessions > 0 ? cost.usd : nil, todayCostSessions: cost.sessions)
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let s = c.lenient(String.self, .generatedAt) { generatedAt = DaemonDate.parse(s) }
        notices = c.lenient([Failable<DaemonNotice>].self, .notices).map { $0.compactMap(\.value) }
        let active = (c.lenient([Failable<DaemonSession>].self, .active) ?? []).compactMap(\.value)
        let others = (c.lenient([Failable<DaemonSession>].self, .others) ?? []).compactMap(\.value)
        var seen = Set<String>()
        // A session can be listed once; first listing (active) wins.
        let archived = (c.lenient([Failable<DaemonSession>].self, .archived) ?? []).compactMap(\.value)
        sessions = (active + others + archived).filter { !$0.key.isEmpty && seen.insert($0.key).inserted }
        claudeUsage = c.lenient(DaemonClaudeLimits.self, .claudeLimits)?.usage
        codexUsage = c.lenient(DaemonCodexUsage.self, .codexUsage)?.usage
        let keepAwake = c.lenient(Bool.self, .keepAwake)
        awakeOffered = keepAwake != nil
        awake = keepAwake == true ? (c.lenient(DaemonAwake.self, .awake) ?? DaemonAwake(until: nil)) : nil
        awakeLidReady = c.lenient(Bool.self, .awakeLidReady) ?? false
        hotspot = c.lenient(DaemonHotspot.self, .hotspot)
        heat = c.lenient(DaemonHeat.self, .heat)
        power = c.lenient(DaemonPower.self, .power)
        awakeLidActions = c.lenient(DaemonLidActions.self, .awakeLidActions)
        awakeOpenActions = c.lenient(DaemonOpenActions.self, .awakeOpenActions)
        awakeLidClosedNow = c.lenient(Bool.self, .awakeLidClosedNow) ?? false
        awakeLastEnd = c.lenient(DaemonAwakeEnd.self, .awakeLastEnd)
        awakeSleepProblem = c.lenient(String.self, .awakeSleepProblem)
        awakeRules = c.lenient(DaemonAwakeRules.self, .awakeRules)
        hostWorkspaces = c.lenient([String].self, .hostWorkspaces) ?? c.lenient([String].self, .oldWorkspaces)
        ducklingsRunning = c.lenient(Int.self, .ducklingsRunning)
        let rawStreams = c.lenient([String: Failable<[Failable<PondStream>]>].self, .pondStreams) ?? [:]
        pondStreams = rawStreams.compactMapValues { $0.value?.compactMap(\.value) }
        struct Unseen: Decodable { var unseen: Int? }
        let rawMemory = c.lenient([String: Failable<Unseen>].self, .pondMemory) ?? [:]
        pondMemory = rawMemory.compactMapValues { $0.value?.unseen }
        railAddons = (c.lenient([Failable<DaemonRailAddon>].self, .railAddons) ?? []).compactMap(\.value)
        deskGlance = c.lenient(DeskGlanceState.self, .deskGlance)
        figcraft = c.lenient(FigcraftState.self, .figcraft)
        cloud = c.lenient(Bool.self, .cloud) ?? true
    }

    public init(generatedAt: Date? = nil, sessions: [DaemonSession], claudeUsage: ProviderUsage? = nil, codexUsage: ProviderUsage? = nil) {
        self.generatedAt = generatedAt
        self.sessions = sessions
        self.claudeUsage = claudeUsage
        self.codexUsage = codexUsage
    }
}

public struct DaemonTranscriptMessage: Decodable, Sendable, Equatable {
    public var id: String
    public var role: String
    public var text: String
    public var at: Date?
    public var turnId: String?
    /// The row's position, as digits (the daemon sends a string).
    public var cursor: String?

    enum CodingKeys: String, CodingKey { case id, role, text, at, turnId, cursor }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        role = try c.decode(String.self, forKey: .role)
        text = c.lenient(String.self, .text) ?? ""
        if let s = c.lenient(String.self, .at) {
            at = DaemonDate.parse(s)
        } else if let n = c.lenient(Double.self, .at) {
            at = Date(timeIntervalSince1970: n > 10_000_000_000 ? n / 1000 : n)
        }
        turnId = c.lenient(String.self, .turnId)
        cursor = c.lenient(String.self, .cursor) ?? c.lenient(Int64.self, .cursor).map(String.init)
    }
}

public struct DaemonTranscript: Decodable, Sendable, Equatable {
    public var messages: [DaemonTranscriptMessage]
    public var complete: Bool
    /// Where the messages before these start; nil when none do (or the daemon cannot page).
    public var nextBefore: String?

    enum CodingKeys: String, CodingKey { case messages, complete, nextBefore }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messages = (c.lenient([Failable<DaemonTranscriptMessage>].self, .messages) ?? []).compactMap(\.value)
        complete = c.lenient(Bool.self, .complete) ?? false
        nextBefore = c.lenient(String.self, .nextBefore) ?? c.lenient(Int64.self, .nextBefore).map(String.init)
    }
}

public struct DaemonLastMessage: Decodable, Sendable, Equatable {
    public var text: String
    enum CodingKeys: String, CodingKey { case text }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        text = c.lenient(String.self, .text) ?? ""
    }
}

public struct DaemonActivity: Decodable, Sendable, Equatable {
    public struct Step: Decodable, Sendable, Equatable {
        public var kind: String
        public var text: String
        public var at: Date?
        enum CodingKeys: String, CodingKey { case kind, text, at }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            kind = c.lenient(String.self, .kind) ?? "note"
            text = c.lenient(String.self, .text) ?? ""
            if let s = c.lenient(String.self, .at) {
                at = DaemonDate.parse(s)
            } else if let n = c.lenient(Double.self, .at) {
                at = Date(timeIntervalSince1970: n > 10_000_000_000 ? n / 1000 : n)
            }
        }
    }
    public var steps: [Step]
    /// A Claude chat's subagents and background shells; empty when the daemon sends none.
    public var background: [DaemonBackgroundTask]
    enum CodingKeys: String, CodingKey { case steps, background }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        steps = (c.lenient([Failable<Step>].self, .steps) ?? []).compactMap(\.value)
        background = (c.lenient([Failable<DaemonBackgroundTask>].self, .background) ?? []).compactMap(\.value)
    }
}

struct DaemonClaudeRefreshBody: Decodable {
    var claudeLimits: DaemonClaudeLimits?
    var throttled: Bool?
    var refreshed: Bool?
    var error: String?
    enum CodingKeys: String, CodingKey { case claudeLimits, throttled, refreshed, error }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        claudeLimits = c.lenient(DaemonClaudeLimits.self, .claudeLimits)
        throttled = c.lenient(Bool.self, .throttled)
        refreshed = c.lenient(Bool.self, .refreshed)
        error = c.lenient(String.self, .error)
    }
}

struct DaemonReplyBody: Decodable {
    var status: String?
    var via: String?
    var reason: String?
    var fallbackReason: String?
    var delivery: String?
    var note: String?
    enum CodingKeys: String, CodingKey { case status, via, reason, fallbackReason, delivery, note }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        status = c.lenient(String.self, .status)
        via = c.lenient(String.self, .via)
        reason = c.lenient(String.self, .reason)
        fallbackReason = c.lenient(String.self, .fallbackReason)
        delivery = c.lenient(String.self, .delivery)
        note = c.lenient(String.self, .note)
    }
}

/// What the daemon says about a Conductor chat's closing question, for the local adapter to lay over a chat
/// it reads itself: the daemon alone reads the agent's last message.
public struct DaemonAskView: Sendable, Equatable {
    public var state: String?
    public var lastActivityAt: Date?
    public var asks: String?
    public init(state: String?, lastActivityAt: Date?, asks: String?) {
        self.state = state; self.lastActivityAt = lastActivityAt; self.asks = asks
    }
}
