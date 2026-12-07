import Foundation

// The logic behind a native chat's controls in the Mac workbench, kept out of the views so it is tested:
// permission modes, the cards an open request becomes, what a card's answer sends, and the live state a
// chat's event stream builds. Nothing here talks to the host.

/// Squeak's permission modes onto the host's strings, and the ⇧⇥ cycle.
public enum NativeModes {
    public static func composerMode(_ permissionMode: String) -> ComposerMode {
        switch permissionMode {
        case "acceptEdits", "auto": .acceptEdits
        case "plan": .plan
        case "bypassPermissions": .skipApprovals
        default: .ask
        }
    }

    public static func permissionMode(_ mode: ComposerMode) -> String {
        switch mode {
        case .ask: "default"
        case .acceptEdits: "acceptEdits"
        case .plan: "plan"
        case .skipApprovals: "bypassPermissions"
        }
    }

    /// Ask, Accept edits, Plan, then Ask again. Skip approvals is only chosen from the menu, and ⇧⇥ leaves it for Ask.
    public static func next(after mode: ComposerMode) -> ComposerMode {
        switch mode {
        case .ask: .acceptEdits
        case .acceptEdits: .plan
        case .plan, .skipApprovals: .ask
        }
    }

    /// The chip's tooltip: the mode's name, with ⇧Tab when the chat can change its mode ("Skip approvals · ⇧Tab").
    public static func chipTooltip(_ mode: ComposerMode, cycles: Bool) -> String {
        cycles ? "\(mode.word) · ⇧Tab" : mode.word
    }

    /// A word beside the chip's icon: only for Accept edits and Plan. Ask is the quiet default and Skip approvals
    /// stays an icon (red, so it is not missed); both say their name in the tooltip and to VoiceOver.
    public static func chipLabel(_ mode: ComposerMode) -> String? {
        switch mode {
        case .ask, .skipApprovals: nil
        case .acceptEdits, .plan: mode.word
        }
    }

    public static let menu: [ComposerMode] = [.ask, .acceptEdits, .plan, .skipApprovals]
    public static let skipWarning = "Skip approvals lets the agent run every command and edit without asking."

    /// Approving a plan leaves plan mode for Accept edits, unless the person already moved the chat elsewhere.
    public static func modeAfterPlanApproval(current: String) -> String? {
        current == "plan" ? "acceptEdits" : nil
    }
}

/// What an open request is, as the card draws it.
public struct NativeCard: Equatable, Sendable, Identifiable {
    public enum Kind: Equatable, Sendable { case approval, plan, question }
    public var id: String
    public var kind: Kind
    public var approval: ApprovalCardModel?
    public var plan: PlanCardModel?
    public var question: QuestionCardModel?
    /// Every question of an AskUserQuestion, in order (`question` is the first).
    public var questionModels: [QuestionCardModel] = []
    /// The question's own words per question, the keys of the `answers` the agent reads.
    public var questionTexts: [String]
    public var multiSelect: Bool
}

public enum NativeCards {
    /// Tools whose approval can also be given for every edit of the chat.
    public static func isEditTool(_ tool: String) -> Bool {
        ["Edit", "Write", "MultiEdit", "NotebookEdit"].contains(tool)
    }

    public static let keepPlanningMessage = "Keep planning; don't make changes yet."

    /// The card's own title already says "plan", so a leading `# Plan` / `## Plan` heading in the markdown is dropped.
    /// Any other leading heading stays: it names this plan.
    public static func dropPlanHeading(_ markdown: String) -> String {
        let trimmed = markdown.drop { $0 == "\n" || $0 == "\r" || $0 == " " }
        guard let eol = trimmed.firstIndex(where: { $0 == "\n" }) ?? Optional(trimmed.endIndex) else { return markdown }
        let first = trimmed[..<eol].trimmingCharacters(in: .whitespaces)
        guard first.hasPrefix("#") else { return markdown }
        let title = first.drop { $0 == "#" }.trimmingCharacters(in: .whitespaces)
        guard title.lowercased() == "plan" else { return markdown }
        return String(trimmed[eol...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// The newest open request is the card: an older one still held is a leftover (the host denies open requests when it
    /// restarts), and the agent's live request is the one that was made last. A request with no time counts as newest.
    public static func card(for requests: [NativeRequest], agent: String, now: Date = Date()) -> NativeCard? {
        newest(of: requests).map { card($0, agent: agent, now: now) }
    }

    public static func newest(of requests: [NativeRequest]) -> NativeRequest? {
        requests.enumerated().max { a, b in
            let ta = a.element.createdAt ?? .distantFuture, tb = b.element.createdAt ?? .distantFuture
            return ta == tb ? a.offset < b.offset : ta < tb
        }?.element
    }

    public static func card(_ r: NativeRequest, agent: String, now: Date = Date()) -> NativeCard {
        let age = shortAge(r.createdAt, now: now)
        let p = r.payload
        let tool = p["toolName"]?.string
        let input = p["input"] ?? .null
        func empty(_ k: NativeCard.Kind) -> NativeCard { NativeCard(id: r.id, kind: k, approval: nil, plan: nil, question: nil, questionTexts: [], multiSelect: false) }

        if r.kind == "plan" || tool == "ExitPlanMode" {
            var c = empty(.plan)
            let text = input["plan"]?.string ?? p["plan"]?.string ?? ""
            c.plan = PlanCardModel(title: "\(agent)'s plan", steps: [], age: age, markdown: dropPlanHeading(text))
            return c
        }
        if r.kind == "question" || tool == "AskUserQuestion" {
            var c = empty(.question)
            let qs = (input["questions"]?.array ?? []).filter { $0["question"]?.string != nil }
            let first = qs.first
            c.questionModels = qs.map { q in
                let options = (q["options"]?.array ?? []).compactMap { o -> QuestionCardModel.Option? in
                    guard let label = o["label"]?.string else { return nil }
                    let rec = label.lowercased().hasSuffix("(recommended)")
                    let title = rec ? String(label.dropLast("(recommended)".count)).trimmingCharacters(in: .whitespaces) : label
                    return .init(title: title, detail: o["description"]?.string.flatMap { $0.isEmpty ? nil : $0 }, recommended: rec)
                }
                return QuestionCardModel(question: q["question"]?.string ?? "", options: options, age: age)
            }
            c.question = c.questionModels.first ?? QuestionCardModel(question: "\(agent) has a question", options: [], age: age)
            c.questionTexts = qs.compactMap { $0["question"]?.string }
            c.multiSelect = first?["multiSelect"]?.bool == true
            return c
        }
        var c = empty(.approval)
        let reason = clean(p["description"]?.string) ?? clean(input["description"]?.string) ?? clean(p["reason"]?.string)
        switch r.kind {
        case "command":
            let cmd = NativeTranscript.codexCommand(p["command"]?.string ?? "")
            c.approval = ApprovalCardModel(tool: "Command", heading: "Run a command", command: cmd.isEmpty ? nil : cmd, reason: reason, age: age)
        case "file_change":
            c.approval = ApprovalCardModel(tool: "File change", heading: clean(p["title"]?.string) ?? "Change files", target: clean(p["grantRoot"]?.string), reason: reason, age: age)
        default:
            let name = tool ?? "a tool"
            let heading = clean(p["title"]?.string) ?? ApprovalPresentation.title(agent: agent, tool: name.hasPrefix("mcp__") ? "MCP" : name)
            let command = name == "Bash" ? clean(input["command"]?.string) : nil
            let target = command == nil
                ? (clean(p["blockedPath"]?.string) ?? clean(input["file_path"]?.string) ?? clean(input["notebook_path"]?.string)
                    ?? clean(input["url"]?.string) ?? clean(input["pattern"]?.string))
                : nil
            let preview: String? = name == "Edit" || name == "MultiEdit"
                ? ApprovalPresentation.diff(old: input["old_string"]?.string, new: input["new_string"]?.string)
                : (name == "Write" ? clean(input["content"]?.string) : nil)
            c.approval = ApprovalCardModel(tool: name.hasPrefix("mcp__") ? "MCP" : name, heading: heading, command: command, target: target, reason: reason, age: age, preview: preview)
        }
        return c
    }

    private static func clean(_ s: String?) -> String? {
        guard let t = s?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty else { return nil }
        return t
    }

    /// "now", "2m", "3h", "2d".
    public static func shortAge(_ at: Date?, now: Date) -> String? {
        guard let at else { return nil }
        let s = max(0, Int(now.timeIntervalSince(at)))
        if s < 45 { return "just now" }
        if s < 3600 { return "\(max(1, s / 60))m ago" }
        if s < 86_400 { return "\(s / 3600)h ago" }
        return "\(s / 86_400)d ago"
    }
}

/// A question card's answers, collected one question at a time (an AskUserQuestion can carry several).
public struct NativeQuestionFlow: Equatable, Sendable {
    public private(set) var index = 0
    public private(set) var answers: [String: String] = [:]
    public let texts: [String]

    public init(texts: [String]) { self.texts = texts }

    public var isComplete: Bool { index >= texts.count }

    /// Records the choice (an option's label, or the person's own words); true once every question has one.
    @discardableResult
    public mutating func answer(_ value: String) -> Bool {
        guard index < texts.count else { return true }
        answers[texts[index]] = value
        index += 1
        return isComplete
    }

    public var json: NativeJSON { .object(answers.mapValues { .string($0) }) }
}

// MARK: Live state

/// What a chat's event stream says right now, built event by event. Persisted messages are the transcript's
/// business (the app rereads it when one lands); this holds what is only on the wire: the streaming text, the
/// open requests, the status.
public struct NativeLiveState: Equatable, Sendable {
    public private(set) var status: String?
    public private(set) var requests: [NativeRequest] = []
    /// The agent's message as it is being written; cleared when the persisted message arrives.
    public private(set) var streamingText = ""
    /// The step the model is on right now, from the stream alone (a thinking block or tool call that has started but
    /// is not a transcript row yet; a long think writes nothing for a minute). Cleared by the persisted message.
    public private(set) var liveStep: ActivityStep?
    public private(set) var lastSeq = 0
    public private(set) var queueDirty = false
    /// What the app should do after applying an event.
    public enum Effect: Equatable, Sendable { case none, transcriptChanged, refetch }

    public init() {}

    public mutating func apply(_ event: NativeEvent) -> Effect {
        switch event {
        case .message(let m):
            // A replay after a reconnect repeats rows: only a new seq counts.
            guard m.seq > lastSeq else { return .none }
            lastSeq = m.seq
            if m.role == "agent", m.kind == "assistant" || m.kind == "item/agentMessage" { streamingText = ""; liveStep = nil }
            if m.role == "user" { streamingText = ""; liveStep = nil }
            return .transcriptChanged
        case .delta(let j):
            if let wait = Self.waitPhase(j) {
                // The host says the request is out and nothing has come back (or the CLI is retrying): never "Thinking…".
                liveStep = wait.map { ActivityStep(kind: Self.waitingKind, text: $0) } ?? (liveStep?.kind == Self.waitingKind ? nil : liveStep)
            }
            else if let t = Self.deltaText(j) { streamingText += t }
            else if Self.startsBlock(j) { streamingText = ""; liveStep = Self.liveStep(of: j, current: liveStep) }
            return .none
        case .status(let s):
            let started = s == "working" && status != "working"
            status = s
            if s != "working" { streamingText = ""; liveStep = nil }
            else if started, liveStep == nil { liveStep = ActivityStep(kind: "thinking", text: Self.thinkingText) }
            return .none
        case .request(let r):
            if !requests.contains(where: { $0.id == r.id }) { requests.append(r) }
            return .none
        case .requestResolved(let id):
            requests.removeAll { $0.id == id }
            return .none
        case .queueChanged:
            queueDirty = true
            return .none
        case .pending:
            // Applied to the pending stack by the app, which owns the Mac's own just-sent cards.
            return .none
        case .timeline, .replyDelta:
            // The timeline reducer's (`TurnTimeline`); this state keeps only what is not in it.
            return .none
        case .reset:
            // The replay that follows is every message again, and the host sends every open request again too.
            lastSeq = 0
            streamingText = ""
            liveStep = nil
            requests = []
            return .refetch
        case .connected:
            // A reconnect: a request resolved while the stream was down must not stay; the replay re-adds the live ones.
            requests = []
            streamingText = ""
            liveStep = nil
            return .refetch
        }
    }

    public static let thinkingText = "Thinking…"
    /// The live step while the request is out and nothing has streamed back: "Waiting for Claude · 4m", "Retrying Claude (2)".
    public static let waitingKind = "waiting"

    /// The host's wait notice (`squeak_phase`, never persisted): its label while waiting or retrying, `.some(nil)` when the
    /// wait ended, nil when this is not one.
    static func waitPhase(_ j: NativeJSON) -> String?? {
        guard j["type"]?.string == "squeak_phase" else { return nil }
        guard let phase = j["phase"]?.string, phase != "none" else { return .some(nil) }
        return .some(j["label"]?.string ?? (phase == "retrying" ? "Retrying Claude" : "Waiting for Claude"))
    }

    /// The wait the feed ends on, if any: the dock says it instead of "Working…".
    public static func waitingLine(_ steps: [ActivityStep]) -> String? {
        guard let last = steps.last, last.kind == waitingKind else { return nil }
        return last.text
    }

    /// The stream's new block as a step: thinking, or a tool call (named before its input has streamed in); a text
    /// block is the streaming text, so it holds no step. A new message with no block yet is the model thinking.
    static func liveStep(of j: NativeJSON, current: ActivityStep?) -> ActivityStep? {
        guard let e = j["event"] else { return current }
        if e["type"]?.string == "message_start" { return ActivityStep(kind: "thinking", text: thinkingText) }
        guard e["type"]?.string == "content_block_start", let block = e["content_block"] else { return current }
        switch block["type"]?.string {
        case "thinking", "redacted_thinking": return ActivityStep(kind: "thinking", text: thinkingText)
        case "tool_use", "server_tool_use":
            return ActivityStep(kind: "tool", text: toolText(block["name"]?.string ?? "tool"), toolId: block["id"]?.string)
        default: return nil
        }
    }

    static func toolText(_ name: String) -> String {
        switch name {
        case "Read": return "Reading a file"
        case "Edit", "MultiEdit": return "Editing a file"
        case "Write": return "Writing a file"
        case "Bash": return "Running a command"
        case "Grep", "Glob": return "Searching the code"
        case "Task", "Agent": return "Starting a duckling"
        case "WebSearch", "WebFetch": return "Searching the web"
        default: return name.hasPrefix("mcp__") ? "Using a tool" : "Using \(name)"
        }
    }

    /// The persisted steps with the live one after them, unless the feed already ends on that step (the row landed).
    public static func withLive(_ steps: [ActivityStep], live: ActivityStep?, working: Bool) -> [ActivityStep] {
        guard working, let live else { return steps }
        if let id = live.toolId, steps.contains(where: { $0.toolId == id }) { return steps }
        if live.kind == "thinking", steps.last?.kind == "thinking" { return steps }
        return steps + [live]
    }

    /// Status says the agent waits on the person but no card is showing: ask the host for its open requests.
    public static func needsRequestRefetch(status: String?, hasCard: Bool) -> Bool {
        guard !hasCard, let status else { return false }
        return ["awaiting_approval", "awaiting_plan", "awaiting_answer"].contains(status)
    }

    /// Replaces what is held with the host's own list (a read of `/requests`).
    public mutating func replaceRequests(_ list: [NativeRequest]) { requests = list }

    public mutating func takeQueueDirty() -> Bool { defer { queueDirty = false }; return queueDirty }

    /// Claude: `stream_event` / `content_block_delta` / `text_delta`. Codex: `item/agentMessage/delta` with `delta`.
    static func deltaText(_ j: NativeJSON) -> String? {
        if j["method"]?.string == "item/agentMessage/delta" { return j["delta"]?.string }
        guard j["type"]?.string == "stream_event", let e = j["event"], e["type"]?.string == "content_block_delta",
              e["delta"]?["type"]?.string == "text_delta" else { return nil }
        return e["delta"]?["text"]?.string
    }

    /// Claude's new message or new content block: what was streaming belongs to the one before.
    static func startsBlock(_ j: NativeJSON) -> Bool {
        guard j["type"]?.string == "stream_event" else { return false }
        let t = j["event"]?["type"]?.string
        return t == "message_start" || t == "content_block_start"
    }
}

public enum NativeQueueNote {
    /// What a 403 on a queued message's action reads as: the card is someone else's and this Mac is not the Owner's.
    public static let notYours = "Only the sender or the Owner can change a queued message."

    public static func isNotYours(_ reason: String) -> Bool { reason == notYours }

    /// The host's 409 for a Claude chat, in the app's words.
    public static func steerRefused(_ reason: String, agent: String) -> String {
        reason.lowercased().contains("can't steer")
            ? "\(agent) can't steer mid-turn; it reads this after the turn."
            : reason
    }
}

// MARK: New chat

public enum NativeWhere: Equatable, Sendable {
    case newWorkspace
    case existing(String)
    case projectFolder
}

/// The New chat sheet's native side: project, where, agent, model, permission mode, first message.
public struct NativeNewChatForm: Equatable, Sendable {
    public var projects: [NativeProject] = []
    public private(set) var projectId: String?
    public var place: NativeWhere = .newWorkspace
    public private(set) var workspaces: [NativeWorkspace] = []
    public var agent: NewChatAgent = .claude
    public private(set) var modelId: String?
    public private(set) var effort: String?
    /// A new thread begins in Skip approvals (the person can pick another; nothing remembers the last pick).
    public var mode: ComposerMode = .skipApprovals { didSet { reconcileChoice() } }
    public var text = ""
    public private(set) var models: [DaemonChatModel] = []
    /// Split the work (Claude only): which models write code and run commands; nil is the thread's own model.
    public var splitCode: String? { didSet { reconcileChoice() } }
    public var splitRun: String? { didSet { reconcileChoice() } }
    /// The shared presets as this Mac resolved them (edits over the built-in defaults), and their names.
    public private(set) var presetSetups: [ChatPreset: ChatSetup] = [:]
    public private(set) var presetNames: [ChatPreset: String] = [:]
    /// What the one model control says it is (`ModelControl`): a preset, Codex or Custom. Balanced until the person or the Pond chose.
    public internal(set) var choice: ModelChoice = .preset(.balanced)
    /// The person, or the Pond's remembered setup, chose: the daemon's model default then never overrides it.
    public internal(set) var choiceMade = false
    /// Duck roles (22.8, `DuckRoles.swift`): the Pond's list, the one chosen by name, and the model it set on the chip.
    public internal(set) var roles: [DuckRole] = []
    public internal(set) var roleName: String?
    var roleModelId: String?

    public init() {}

    public var project: NativeProject? { projects.first { $0.id == projectId } }
    public var agentModels: [DaemonChatModel] { models.filter { $0.agent == agent.rawValue } }
    public var chosenModel: DaemonChatModel? { agentModels.first { $0.id == modelId } }
    public var trimmedText: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    public mutating func setProjects(_ list: [NativeProject], select id: String? = nil) {
        projects = list
        if let id, list.contains(where: { $0.id == id }) { projectId = id }
        else if project == nil { projectId = list.first?.id }
        workspaces = []
        if case .existing = place { place = .newWorkspace }
    }

    public mutating func choose(project id: String) {
        guard projects.contains(where: { $0.id == id }), id != projectId else { return }
        projectId = id
        workspaces = []
        if case .existing = place { place = .newWorkspace }
    }

    public mutating func setWorkspaces(_ list: [NativeWorkspace]) {
        workspaces = list.filter { $0.state != "archived" }
        if case .existing(let id) = place, !workspaces.contains(where: { $0.id == id }) { place = .newWorkspace }
    }

    public mutating func setModels(_ list: [DaemonChatModel]) {
        models = list
        reconcileModel()
        applyDefaultChoice()
    }

    public mutating func choose(agent a: NewChatAgent) {
        agent = a; modelPicked = false; modelId = nil; effort = nil; splitCode = nil; splitRun = nil; choiceMade = false
        reconcileModel()
        applyDefaultChoice()
    }

    /// Takes the presets from the Mac's copy of the daemon's document (`ChatPresetPreferences`), checked against the models.
    public mutating func loadPresets(_ prefs: ChatPresetPreferences) {
        presetSetups = [:]; presetNames = [:]
        for p in [ChatPreset.best, .balanced, .save] {
            presetNames[p] = prefs.title(for: p)
            if let s = prefs.setup(for: p, agent: .claude, models: models) { presetSetups[p] = s }
        }
        applyDefaultChoice()
    }

    /// The person picked this model (the picker, or a preset). A model the form fell back to (`reconcileModel`) is not one.
    public private(set) var modelPicked = false

    public mutating func pick(modelId id: String) {
        guard agentModels.contains(where: { $0.id == id }) else { return }
        modelPicked = true
        setModel(id)
        reconcileChoice()
    }

    private mutating func setModel(_ id: String) {
        guard let m = agentModels.first(where: { $0.id == id }) else { return }
        modelId = m.id
        if let e = effort, m.levels.contains(e) {} else { effort = m.levels.isEmpty ? nil : (m.defaultLevel ?? m.levels.first) }
    }

    /// Sets the whole setup at once (a preset, the Pond's remembered one, a Custom edit) without calling it a pick of a model:
    /// the model, its level, who codes, who runs and plan first. Never changes the agent: `choose(agent:)` first for that.
    mutating func apply(setup s: ChatSetup, as c: ModelChoice) {
        if let id = s.modelId { setModel(id) }
        if let l = s.level, chosenModel?.levels.contains(l) == true { effort = l }
        splitCode = agent == .claude ? s.code : nil
        splitRun = agent == .claude ? s.run : nil
        set(planFirst: agent == .claude && s.planFirst)
        choice = c
    }

    /// What the daemon says a new Duck in this Pond starts with. The setup the Pond last chose wins (a preset, Custom or Codex, all of
    /// it); with none, Balanced stands, unless the Pond's own default is Codex. Never overrides what the person has chosen here.
    public mutating func applyDaemonDefaults(_ d: PondStartAnswer.Defaults?) {
        guard let d, !modelPicked, !choiceMade else { return }
        if let remembered = d.setup, remembered.resolved(models: models) != nil { applyRemembered(remembered); return }
        guard d.agent == NewChatAgent.codex.rawValue, models.contains(where: { $0.agent == d.agent && $0.id == d.model }) else { return }
        choose(agent: .codex)
        setModel(d.model)
        choice = .codex
    }

    public mutating func pick(effort e: String) {
        // A level the model does not list is not one: the Custom row only offers the model's own.
        guard chosenModel?.levels.contains(e) == true else { return }
        effort = e
        reconcileChoice()
    }

    private mutating func reconcileModel() {
        if let id = modelId, agentModels.contains(where: { $0.id == id }) { return }
        if let first = agentModels.first { setModel(first.id) } else { modelId = nil; effort = nil }
    }

    /// The branch a new workspace will take its name from is the host's to choose: the form only says it is new.
    public var canStart: Bool {
        guard project != nil, modelId != nil, !trimmedText.isEmpty, trimmedText.count <= NewChatForm.maxLength else { return false }
        if case .existing(let id) = place { return workspaces.contains { $0.id == id } }
        return true
    }

    public var startLabel: String {
        if case .newWorkspace = place { return "Create stream and start" }
        return "Start chat"
    }

    /// What `POST /native/sessions` takes; nil while the form is incomplete.
    public var request: NativeNewSession? {
        guard canStart, let project, let modelId else { return nil }
        var spec = NativeNewSession(
            agent: agent.rawValue, model: modelId, permissionMode: NativeModes.permissionMode(mode), effort: effort, text: trimmedText)
        switch place {
        case .newWorkspace: spec.projectId = project.id; spec.newWorkspace = true
        case .existing(let id): spec.workspaceId = id; spec.projectId = project.id
        case .projectFolder: spec.cwd = project.rootPath; spec.projectId = project.id
        }
        return spec
    }
}

// MARK: Titles and times

public enum NativeTitles {
    /// A chat with no title yet, and none of its words known, is "New chat" rather than a folder or blank.
    public static func fallback(title: String?, firstMessage: String?) -> String {
        if let t = title?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty { return t }
        if let m = firstMessage?.trimmingCharacters(in: .whitespacesAndNewlines), !m.isEmpty {
            let line = m.split(separator: "\n").first.map(String.init) ?? m
            return line.count > 60 ? String(line.prefix(59)) + "…" : line
        }
        return "New chat"
    }
}
