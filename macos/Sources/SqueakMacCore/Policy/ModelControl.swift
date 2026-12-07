import Foundation

// The one model control (DESIGN.md "The one popover style"; the approved mock `model-control`): ONE pill ("Balanced ⌄" and the
// quiet words "Opus plans · Sonnet codes") and ONE popover, on the New duck page, Start a duck and a Duck's own composer.
// Everything it decides is here: the pill words, which rows show and are ticked, the Custom fields that are valid for the
// model, and how a choice becomes a setup and a setup becomes a choice. The views only draw it. The Room composer and the
// quick-send popup have no model control: the Room picks the Duck.

/// What the person picked in the popover: one of the three presets (never `.custom`), Codex, or Custom.
public enum ModelChoice: Equatable, Sendable {
    case preset(ChatPreset)
    case codex
    case custom

    /// The stored name (the Pond remembers it): the preset's id, `codex` or `custom`.
    public var key: String {
        switch self {
        case .preset(let p): p.rawValue
        case .codex: "codex"
        case .custom: "custom"
        }
    }

    public init?(key: String) {
        switch key {
        case "codex": self = .codex
        case "custom": self = .custom
        default:
            guard let p = ChatPreset(rawValue: key), p != .custom else { return nil }
            self = .preset(p)
        }
    }
}

/// The pill, the rows and the Custom panel for one composer. A value: build it from what the composer holds, read it, draw it.
public struct ModelControl: Equatable, Sendable {
    /// One preset row: a title, one line, and whether it is ticked or may be picked.
    public struct Row: Equatable, Sendable, Identifiable {
        public var preset: ChatPreset
        public var title: String
        public var detail: String
        public var checked: Bool
        /// False in a Duck that already runs as Codex: a preset is Claude's and cannot apply there.
        public var enabled: Bool
        public var id: ChatPreset { preset }
    }

    /// One choice in a segmented row of the Custom panel.
    public struct Option: Equatable, Sendable, Identifiable {
        public var id: String
        public var title: String
        public var selected: Bool
    }

    public let agent: NewChatAgent
    public let setup: ChatSetup
    public let choice: ModelChoice
    public let models: [DaemonChatModel]
    /// The presets as the daemon resolved them (edits laid over the built-in defaults), and their custom names.
    public let setups: [ChatPreset: ChatSetup]
    public let names: [ChatPreset: String]
    /// False in a Duck that already runs: its agent cannot change, so Codex is not offered there.
    public let canSwitchAgent: Bool

    public init(agent: NewChatAgent, setup: ChatSetup, choice: ModelChoice, models: [DaemonChatModel],
                setups: [ChatPreset: ChatSetup], names: [ChatPreset: String] = [:], canSwitchAgent: Bool = true) {
        self.agent = agent; self.setup = setup; self.choice = choice; self.models = models
        self.setups = setups; self.names = names; self.canSwitchAgent = canSwitchAgent
    }

    // MARK: Mapping, setup to choice and back

    /// The presets the models back (the daemon lists no Claude model: none), in the popover's order.
    public static func resolvedSetups(models: [DaemonChatModel], preferences: ChatPresetPreferences? = nil) -> [ChatPreset: ChatSetup] {
        var out: [ChatPreset: ChatSetup] = [:]
        for p in ModelControl.presetOrder {
            if let s = preferences?.setup(for: p, agent: .claude, models: models) ?? ChatPresets.setup(for: p, agent: .claude, models: models) { out[p] = s }
        }
        return out
    }

    public static let presetOrder: [ChatPreset] = [.best, .balanced, .save]

    /// What a choice sets. A preset is its own setup; Codex is its first listed model at that model's default level, with no split;
    /// Custom keeps what is there (the fields edit it). Nil when the models cannot back the choice.
    public func setup(for choice: ModelChoice) -> ChatSetup? {
        switch choice {
        case .preset(let p): return setups[p]
        case .custom: return setup
        case .codex:
            guard let m = ChatPresets.models(models, .codex).first else { return nil }
            return ChatSetup(modelId: m.id, level: m.defaultLevel ?? m.levels.first)
        }
    }

    /// The choice a bare setup is: its preset when it is exactly one, Codex for a Codex model, else Custom. The round trip of
    /// `setup(for:)`: a preset's setup reads back as that preset.
    public static func choice(of setup: ChatSetup, agent: NewChatAgent, setups: [ChatPreset: ChatSetup]) -> ModelChoice {
        if agent == .codex { return .codex }
        if let p = presetOrder.first(where: { setups[$0] == setup }) { return .preset(p) }
        return .custom
    }

    /// The choice a Duck that already runs is on: Claude with what was applied there (`record`) and still matching the
    /// model it runs, else what the model and level alone say.
    public static func choice(forChatModel modelId: String?, level: String?, agent: NewChatAgent, record: ChatSplitRecord?,
                              setups: [ChatPreset: ChatSetup]) -> (choice: ModelChoice, setup: ChatSetup) {
        let bare = ChatSetup(modelId: modelId, level: level)
        if agent == .codex { return (.codex, bare) }
        if let record, record.setup.modelId == modelId, record.setup.level == level {
            return (choice(of: record.setup, agent: agent, setups: setups), record.setup)
        }
        return (choice(of: bare, agent: agent, setups: setups), bare)
    }

    /// The control of a Duck that already runs: its model and level, and what a preset applied there (`record`). The agent cannot change
    /// mid-chat, so Codex is not offered; a change applies from the next message.
    public static func forChat(modelId: String?, level: String?, agent: NewChatAgent, record: ChatSplitRecord?, models: [DaemonChatModel],
                               setups: [ChatPreset: ChatSetup], names: [ChatPreset: String] = [:]) -> ModelControl {
        let now = choice(forChatModel: modelId, level: level, agent: agent, record: record, setups: setups)
        return ModelControl(agent: agent, setup: now.setup, choice: now.choice, models: models, setups: setups, names: names, canSwitchAgent: false)
    }

    // MARK: The pill

    /// "Balanced", "Custom · Opus · high" or "Codex · GPT 5.5 · high".
    public var pillTitle: String {
        switch choice {
        case .preset(let p):
            return names[p] ?? p.title
        case .custom:
            return (["Custom", leadFamily] + [levelWords(setup.level)].compactMap { $0 }).joined(separator: " · ")
        case .codex:
            let name = leadModel.map { ChatPresets.shortName($0.label) } ?? "Codex"
            return (["Codex", name == "Codex" ? nil : name, levelWords(setup.level)].compactMap { $0 }).joined(separator: " · ")
        }
    }

    /// The quiet words beside the pill: "Opus plans · Sonnet codes". Nil when there is nothing to add.
    public var pillDetail: String? {
        guard choice != .codex else { return nil }
        // A preset says who plans and codes; Custom also says who runs tests, so nothing it set is hidden.
        return Self.detail(of: setup, lead: leadFamily, short: choice != .custom).nilIfEmpty
    }

    /// The pill's help and accessibility line: everything the setup does.
    public var help: String {
        let what = Self.detail(of: setup, lead: leadFamily, short: false)
        return what.isEmpty ? pillTitle : "\(pillTitle): \(what)"
    }

    /// The lead model's family word: "Opus 5.5 · 1M" is "Opus".
    public var leadFamily: String { Self.family(leadModel?.label ?? (agent == .claude ? "Claude" : "Codex")) }
    private var leadModel: DaemonChatModel? { ChatPresets.models(models, agent).first { $0.id == setup.modelId } }

    public static func family(_ label: String) -> String {
        ChatPresets.shortName(label).split(separator: " ").first.map(String.init) ?? label
    }

    /// "xhigh" reads "extra high"; the rest as the daemon names them.
    public func levelWords(_ level: String?) -> String? { level.map { $0 == "xhigh" ? "extra high" : $0 } }
    static func words(level: String) -> String { level == "xhigh" ? "extra high" : level }

    /// Who does what, in the mock's words. A helper that codes: "Opus plans · Sonnet codes"; coding by the lead and a helper that
    /// runs: "Haiku runs tests"; no helper: "Opus does it all". `short` (a preset on the pill) leaves the test runner out.
    static func detail(of s: ChatSetup, lead: String, short: Bool) -> String {
        var parts: [String] = []
        let coder = s.code.map { ChatPresets.workerName($0) }.flatMap { $0 == lead ? nil : $0 }
        let runner = s.run.map { ChatPresets.workerName($0) }.flatMap { $0 == lead ? nil : $0 }
        if let coder {
            parts += ["\(lead) plans", "\(coder) codes"]
            if let runner, !short { parts.append("\(runner) runs tests") }
        } else if let runner, !short {
            parts.append("\(runner) runs tests")
        } else {
            parts.append("\(lead) does it all")
        }
        if s.planFirst { parts.append("asks before changes") }
        return parts.joined(separator: " · ")
    }

    // MARK: Rows

    /// The preset rows to show, each with a title and one line. A preset the daemon's models cannot back is not shown.
    public var rows: [Row] {
        Self.presetOrder.compactMap { p in
            guard let s = setups[p] else { return nil }
            return Row(preset: p, title: names[p] ?? p.title, detail: rowDetail(p, s), checked: choice == .preset(p),
                       enabled: agent == .claude || canSwitchAgent)
        }
    }

    /// "Opus does it all · for hard work", "Opus plans · Sonnet codes · Haiku runs tests", "Sonnet plans · Haiku codes".
    func rowDetail(_ p: ChatPreset, _ s: ChatSetup) -> String {
        let lead = Self.family(ChatPresets.models(models, .claude).first { $0.id == s.modelId }?.label ?? "Claude")
        let coder = s.code.map { ChatPresets.workerName($0) }
        var parts: [String]
        if coder == nil || coder == lead {
            parts = ["\(lead) does it all"]
            if p == .best { parts.append("for hard work") }
        } else {
            parts = ["\(lead) plans", "\(coder!) codes"]
            if let run = s.run.map({ ChatPresets.workerName($0) }), run != coder { parts.append("\(run) runs tests") }
        }
        if s.planFirst { parts.append("asks before changes") }
        return parts.joined(separator: " · ")
    }

    /// Codex is offered when the daemon lists a Codex model and the Duck is not yet running as Claude.
    public var offersCodex: Bool { canSwitchAgent && !ChatPresets.models(models, .codex).isEmpty }
    public var codexChecked: Bool { choice == .codex }
    public static let codexDetail = "OpenAI\u{2019}s agent"
    public static let customTitle = "Custom\u{2026}"
    public static let customHint = "choose each model"
    public static let footer = "Remembered for this Pond"
    public var customChecked: Bool { choice == .custom }

    // MARK: Custom

    /// The fields of the Custom panel, only what is valid for the lead model. Codex has no helpers and no plan-first.
    public struct Custom: Equatable, Sendable {
        public var leads: [Option]
        /// Only the levels the model lists; empty hides the row.
        public var efforts: [Option]
        public var coders: [Option]
        public var runners: [Option]
        public var offersSplit: Bool
        public var askBeforeChanges: Bool
    }

    /// The panel for this setup. Lead choices are the current agent's models; the effort levels are the lead model's own.
    public var custom: Custom {
        let list = ChatPresets.models(models, agent)
        let families = list.map { Self.family($0.label) }
        let leads = list.enumerated().map { i, m in
            // "Opus" when the family is unique in the list, else the name with its version so two Opuses stay apart.
            Option(id: m.id, title: families.filter { $0 == families[i] }.count == 1 ? families[i] : Self.longName(m), selected: m.id == setup.modelId)
        }
        let levels = leadModel?.levels ?? []
        let efforts = levels.map { Option(id: $0, title: Self.words(level: $0), selected: $0 == setup.level) }
        return Custom(leads: leads, efforts: efforts, coders: Self.workerOptions(current: setup.code), runners: Self.workerOptions(current: setup.run),
                      offersSplit: agent == .claude, askBeforeChanges: setup.planFirst)
    }

    static func longName(_ m: DaemonChatModel) -> String {
        ChatPresets.shortName(m.label) + (m.label.contains("1M") ? " 1M" : "")
    }

    /// "Same as lead" (id ""), Sonnet and Haiku; a worker the setup already names (Opus for Best) is shown too, so what is set is never hidden.
    public static func workerOptions(current: String?) -> [Option] {
        var ids = ["sonnet", "haiku"]
        if let current, !ids.contains(current) { ids.append(current) }
        return [Option(id: "", title: "Same as lead", selected: current == nil)]
            + ids.map { Option(id: $0, title: ChatPresets.workerName($0), selected: $0 == current) }
    }

    // MARK: Editing Custom

    /// A new lead model: its own effort when the old level is not one of its levels.
    public func settingLead(_ modelId: String) -> ChatSetup {
        var s = setup
        s.modelId = modelId
        return ChatPresets.sanitised(s, agent: agent, models: models)
    }

    /// An effort the lead model does not list is ignored.
    public func settingEffort(_ level: String) -> ChatSetup {
        guard leadModel?.levels.contains(level) == true else { return setup }
        var s = setup
        s.level = level
        return s
    }

    /// Who codes; "" is the lead itself. Claude only.
    public func settingCoder(_ id: String) -> ChatSetup { editing { $0.code = id.isEmpty ? nil : id } }
    public func settingRunner(_ id: String) -> ChatSetup { editing { $0.run = id.isEmpty ? nil : id } }
    public func settingAskBeforeChanges(_ on: Bool) -> ChatSetup { editing { $0.planFirst = on } }

    private func editing(_ change: (inout ChatSetup) -> Void) -> ChatSetup {
        guard agent == .claude else { return setup }
        var s = setup
        change(&s)
        return s
    }

    // MARK: What the Pond remembers

    /// The wire body for the Pond's remembered setup (`PUT /native/projects/<id>/model-setup`).
    public func remembered() -> RememberedSetup? { Self.remembered(choice: choice, agent: agent, setup: setup) }

    public static func remembered(choice: ModelChoice, agent: NewChatAgent, setup: ChatSetup) -> RememberedSetup? {
        guard let modelId = setup.modelId else { return nil }
        return RememberedSetup(preset: choice.key, agent: agent.rawValue, modelId: modelId, level: setup.level, code: setup.code, run: setup.run,
                               planFirst: setup.planFirst)
    }

    /// What a mid-chat change remembers for the Pond: the setup the Duck now runs, so "Remembered for this Pond" stays true.
    /// A preset row is that preset; any other edit is Custom; a Codex Duck is Codex.
    public static func remembered(afterChatChange preset: ChatPreset, agent: NewChatAgent, setup: ChatSetup) -> RememberedSetup? {
        let choice: ModelChoice = agent == .codex ? .codex : (preset == .custom ? .custom : .preset(preset))
        return remembered(choice: choice, agent: agent, setup: setup)
    }
}

private extension String { var nilIfEmpty: String? { isEmpty ? nil : self } }

/// What a Pond remembers of the last setup it started a Duck with: the daemon's `PondSetup`, both directions.
public struct RememberedSetup: Codable, Equatable, Sendable {
    public var preset: String
    public var agent: String
    public var modelId: String
    public var level: String?
    public var code: String?
    public var run: String?
    public var planFirst: Bool

    public init(preset: String, agent: String, modelId: String, level: String? = nil, code: String? = nil, run: String? = nil, planFirst: Bool = false) {
        self.preset = preset; self.agent = agent; self.modelId = modelId; self.level = level; self.code = code; self.run = run; self.planFirst = planFirst
    }

    /// The choice and setup this is today: nil when its model is not in the daemon's list (the default stands).
    public func resolved(models: [DaemonChatModel]) -> (agent: NewChatAgent, choice: ModelChoice, setup: ChatSetup)? {
        guard let agent = NewChatAgent(rawValue: agent), let choice = ModelChoice(key: preset),
              ChatPresets.models(models, agent).contains(where: { $0.id == modelId }) else { return nil }
        let s = ChatPresets.sanitised(ChatSetup(modelId: modelId, level: level, code: code, run: run, planFirst: planFirst), agent: agent, models: models)
        return (agent, choice, s)
    }
}

/// `GET/PUT /native/projects/<id>/model-setup`: `{ "setup": null | RememberedSetup }`.
public struct RememberedSetupBody: Codable, Equatable, Sendable {
    public var setup: RememberedSetup?
    public init(setup: RememberedSetup?) { self.setup = setup }
    enum CodingKeys: String, CodingKey { case setup }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(setup, forKey: .setup) // null is written: it forgets the setup
    }
}
