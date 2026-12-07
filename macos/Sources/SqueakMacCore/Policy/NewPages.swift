import Foundation

/// The three creation pages (DESIGN.md "Create"): New pond, New branch, New thread. Pure logic, nothing here acts.
public enum NewPage: Equatable, Sendable {
    case pond
    case branch(projectId: String, source: NewBranchPreset = .newFromDefault)
    /// A thread in a branch; both nil means "the most recently active branch".
    case thread(projectId: String?, workspaceId: String?)
    /// A chat in a host app's workspace (its ticked workspace), started through the daemon.
    case hostThread(workspaceId: String)
}

/// Which choice the New branch page opens with (the pond menu's items).
public enum NewBranchPreset: Equatable, Sendable {
    case newFromDefault
    case newFrom(base: String)
    case openBranch
    case openPullRequest
    case forIssue

    public var title: String {
        switch self {
        case .newFromDefault, .newFrom: "New stream"
        case .openBranch: "Open stream"
        case .openPullRequest: "Open pull request"
        case .forIssue: "New stream for issue"
        }
    }

    public var buttonTitle: String {
        switch self {
        case .newFromDefault, .newFrom: "Create stream"
        case .openBranch, .openPullRequest: "Open stream"
        case .forIssue: "Create stream"
        }
    }

    /// The source is fixed by the menu item the page was opened from (no "Start from" menu).
    public var namesItself: Bool {
        switch self {
        case .newFromDefault, .newFrom: false
        case .openBranch, .openPullRequest, .forIssue: true
        }
    }

    /// The start the page opens with.
    public var start: NewBranchStart {
        switch self {
        case .newFromDefault: .defaultBranch
        case .newFrom(let b): .branch(b)
        case .openBranch: .openBranch("")
        case .openPullRequest: .pullRequest("")
        case .forIssue: .issue("")
        }
    }
}

/// Where a creation was asked for.
public enum NewEntry: Equatable, Sendable {
    /// The sidebar's top "Create".
    case sidebarCreate
    /// The "+" next to a pond.
    case pondPlus(projectId: String, source: NewBranchPreset = .newFromDefault)
    /// The "+" on a branch (or the tab strip's "+").
    case branchPlus(projectId: String, workspaceId: String)
    /// ⌘N and the command palette: no place is named.
    case newThreadShortcut
    /// The "+" on a place of a kind the host owns.
    case placeKind(PlaceKind)
}

/// A kind of place a creation can be asked for, named for what it is, not for the add-on that supplies it.
public enum PlaceKind: Equatable, Sendable {
    /// A workspace a host app owns (an add-on lists it), by its workspace id.
    case hostWorkspace(String)
}

public enum NewPages {
    /// The line above the New pond choices when a thread or stream was asked for with no pond to put it in.
    public static let makePondFirst = "Make a pond first: ducks live in a pond."

    /// What an entry opens, given whether any pond exists. Threads and streams need a pond, so without one they
    /// lead to New pond (`needsPondFirst` says to show the line above the choices).
    public static func resolve(_ entry: NewEntry, hasPond: Bool) -> (page: NewPage, needsPondFirst: Bool) {
        resolve(page(for: entry), hasPond: hasPond)
    }

    /// The same decision for a page already chosen (every way into the thread and stream pages goes through it).
    public static func resolve(_ page: NewPage, hasPond: Bool) -> (page: NewPage, needsPondFirst: Bool) {
        guard !hasPond else { return (page, false) }
        switch page {
        case .thread, .branch: return (.pond, true)
        case .pond, .hostThread: return (page, false)
        }
    }

    public static func page(for entry: NewEntry) -> NewPage {
        switch entry {
        case .sidebarCreate: .pond
        case .pondPlus(let p, let src): .branch(projectId: p, source: src)
        case .branchPlus(let p, let w): .thread(projectId: p, workspaceId: w)
        case .newThreadShortcut: .thread(projectId: nil, workspaceId: nil)
        case .placeKind(.hostWorkspace(let w)): .hostThread(workspaceId: w)
        }
    }
}

/// Which Pond a New duck with no Pond named (⌘N, the palette) starts in. Which Pond a duck may start in, where and on which Mac
/// is the daemon's answer (`PondStartDoor`); this only picks the Pond.
public enum NewThreadTarget {
    /// Where a thread last ran: a live stream (`workspaceId`) or a pond's Main (nil).
    public struct Recent: Equatable, Sendable {
        public var projectId: String
        public var workspaceId: String?
        public var at: Date
        public init(projectId: String, workspaceId: String?, at: Date) { self.projectId = projectId; self.workspaceId = workspaceId; self.at = at }
    }

    /// A global open (no pond, no stream named) always becomes a concrete target: the most recent place a thread ran, else
    /// the preferred (selected) Pond, else the first one; with no Pond at all, New pond. A page that already names a Pond
    /// or a Stream is returned as it is: a plain folder is a Pond like any other and never redirects.
    public static func resolve(_ page: NewPage, projectIds: [String], recent: [Recent] = [], preferredProjectId: String? = nil) -> NewPage {
        guard case .thread(nil, nil) = page else { return page }
        let known = Set(projectIds)
        if let r = recent.filter({ known.contains($0.projectId) }).max(by: { $0.at < $1.at }) {
            return .thread(projectId: r.projectId, workspaceId: r.workspaceId)
        }
        if let id = preferredProjectId, known.contains(id) { return .thread(projectId: id, workspaceId: nil) }
        if let first = projectIds.first { return .thread(projectId: first, workspaceId: nil) }
        return .pond
    }

    /// The calm empty state when the page is reached with nothing to start in (a Stream that went away).
    public static let emptyTitle = "No stream to start a duck in"
    public static let emptyDetail = "Ducks run in a stream. Make one in a pond and it will be here."
    public static let emptyButton = "Create a stream"
}

// MARK: New pond

public enum NewPondKind: String, CaseIterable, Sendable, Equatable {
    case blank, folder, clone

    public var title: String {
        switch self {
        case .blank: "Start a new pond"
        case .folder: "A folder on this Mac"
        case .clone: "Clone a repository"
        }
    }
}

/// The folder a "Start a new pond" makes: `~/Squeak/<name>`. Pure rules; the app does the disk work.
public enum PondFolder {
    public static let maxNameLength = 60
    public static let folderName = "Squeak"

    /// What is at the target path.
    public enum Existing: Equatable, Sendable { case missing, empty, notEmpty }

    /// The name as a folder name: trimmed, `/` `\` `:` become `-`. Nil when empty, over 60 characters, or `.`/`..`.
    public static func sanitized(_ raw: String) -> String? {
        let t = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .map { "/\\:".contains($0) ? "-" : String($0) }.joined()
        guard !t.isEmpty, t.count <= maxNameLength, t != ".", t != ".." else { return nil }
        return t
    }

    /// Why a typed name cannot be used, as a plain sentence; nil when it can (or nothing is typed yet).
    public static func nameProblem(_ raw: String) -> String? {
        if raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { return nil }
        return sanitized(raw) == nil ? "Use a name of 1 to \(maxNameLength) characters." : nil
    }

    public static func path(home: String, name: String) -> String? {
        guard let n = sanitized(name) else { return nil }
        return ((home as NSString).appendingPathComponent(folderName) as NSString).appendingPathComponent(n)
    }

    /// A folder with something in it is never adopted; a missing or empty one is fine.
    public static func refusal(for existing: Existing, name: String) -> String? {
        existing == .notEmpty ? "\u{201C}\(sanitized(name) ?? name)\u{201D} already exists in ~/Squeak and has files in it. Pick another name, or use \u{201C}A folder on this Mac\u{201D}." : nil
    }
}

public struct NewPondForm: Equatable, Sendable {
    public var kind: NewPondKind = .blank
    public var name = ""
    public private(set) var folderPath: String?
    public var cloneURL = ""
    /// The name was typed by the person: a later folder pick leaves it alone.
    private var nameEdited = false

    public init() {}

    public mutating func setName(_ text: String) { name = text; nameEdited = !text.trimmingCharacters(in: .whitespaces).isEmpty }

    /// A folder was picked: the name fills from the folder unless the person already typed one.
    public mutating func chooseFolder(_ path: String) {
        folderPath = path
        if !nameEdited { name = (path as NSString).lastPathComponent }
    }

    public var buttonTitle: String { "Create pond" }

    public var canCreate: Bool {
        switch kind {
        case .blank: PondFolder.sanitized(name) != nil
        case .folder: folderPath?.isEmpty == false
        case .clone: !cloneURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
    }
}

// MARK: New branch

public enum NewBranchStart: Equatable, Sendable {
    case defaultBranch
    case branch(String)
    case openBranch(String)
    case pullRequest(String)
    case issue(String)

    public var menuTitle: String {
        switch self {
        case .defaultBranch: "The default branch"
        case .branch: "Another branch"
        case .openBranch: "An existing branch"
        case .pullRequest: "A pull request"
        case .issue: "An issue"
        }
    }

    public var placeholder: String {
        switch self {
        case .defaultBranch: ""
        case .branch, .openBranch: "Branch name"
        case .pullRequest: "#123 or the PR's URL"
        case .issue: "#45 or the issue's URL"
        }
    }

    public var input: String {
        switch self {
        case .defaultBranch: ""
        case .branch(let s), .openBranch(let s), .pullRequest(let s), .issue(let s): s
        }
    }

    public func with(input: String) -> NewBranchStart {
        switch self {
        case .defaultBranch: .defaultBranch
        case .branch: .branch(input)
        case .openBranch: .openBranch(input)
        case .pullRequest: .pullRequest(input)
        case .issue: .issue(input)
        }
    }

    /// The host source; nil for the default branch (no source) and for input that does not parse.
    public var source: NativeWorkspaceSource? {
        switch self {
        case .defaultBranch: nil
        case .branch(let s): NativeWorkspaceSource.parse(s, as: "base")
        case .openBranch(let s): NativeWorkspaceSource.parse(s, as: "branch")
        case .pullRequest(let s): NativeWorkspaceSource.parse(s, as: "pr")
        case .issue(let s): NativeWorkspaceSource.parse(s, as: "issue")
        }
    }
}

public struct NewBranchForm: Equatable, Sendable {
    /// The stream's name as the person sees it ("Detached HEAD Duck"): filled from the host's suggestion, typing overrides.
    public var name = ""
    public var start: NewBranchStart = .defaultBranch
    public let defaultBranch: String
    public let preset: NewBranchPreset
    /// The host answered `suggest-stream`, so it reads a typed `name` as the title; an older one only takes a branch.
    public private(set) var hostNamesStreams = false
    /// The person typed in the field: a suggestion never replaces it.
    public private(set) var nameEdited = false

    public init(defaultBranch: String, preset: NewBranchPreset = .newFromDefault) {
        self.defaultBranch = defaultBranch.isEmpty ? "main" : defaultBranch
        self.preset = preset
        start = preset.start
    }

    /// The person typed (or cleared) the name.
    public mutating func setName(_ text: String) {
        name = text
        nameEdited = !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    /// The host suggested a name: it fills the field unless the person already typed one; `force` (the dice) replaces it.
    public mutating func applySuggestion(_ suggestion: NativeStreamSuggestion, force: Bool = false) {
        hostNamesStreams = true
        if force || !nameEdited {
            name = suggestion.title
            nameEdited = false
        }
    }

    /// The name field shows wherever the branch is new (from the default, a base or an issue); an opened branch and
    /// a pull request keep their own branch's name, so there it is hidden.
    public var showsName: Bool {
        switch start {
        case .defaultBranch, .branch, .issue: true
        case .openBranch, .pullRequest: false
        }
    }

    private var typedName: String? {
        guard showsName else { return nil }
        let t = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.isEmpty ? nil : t
    }

    /// The stream name sent as `name` (title, slugged by the host). Empty means the host picks one.
    public var nameToSend: String? { hostNamesStreams ? typedName : nil }

    /// A host too old to suggest names reads the field as the exact git branch, as before.
    public var branchToSend: String? { hostNamesStreams ? nil : typedName }

    /// "Start from" shows the default branch, or what was chosen instead.
    public var startLabel: String {
        switch start {
        case .defaultBranch: defaultBranch
        case .branch(let s): s.trimmingCharacters(in: .whitespaces).isEmpty ? "another branch" : s
        case .openBranch(let s): s.trimmingCharacters(in: .whitespaces).isEmpty ? "an existing branch" : s
        case .pullRequest(let s): s.trimmingCharacters(in: .whitespaces).isEmpty ? "a pull request" : "PR \(s)"
        case .issue(let s): s.trimmingCharacters(in: .whitespaces).isEmpty ? "an issue" : "issue \(s)"
        }
    }

    public var canCreate: Bool {
        if showsName, !hostNamesStreams, branchToSend == nil { return false }
        if case .defaultBranch = start { return true }
        return start.source != nil
    }
}

// MARK: Pickers

public enum PickerKind: Equatable, Sendable { case branches, pulls, issues }

extension NewBranchStart {
    /// Which list the page offers for this source; the default branch needs none.
    public var picker: PickerKind? {
        switch self {
        case .defaultBranch: nil
        case .branch, .openBranch: .branches
        case .pullRequest: .pulls
        case .issue: .issues
        }
    }

    /// What picking a row puts in the input: a branch's name, a pull request's or issue's "#number".
    public static func input(branch: NativeBranchChoice) -> String { branch.name }
    public static func input(item: NativePickItem) -> String { "#\(item.number)" }
}

public struct BranchRow: Equatable, Sendable, Identifiable {
    public var branch: NativeBranchChoice
    public var id: String { branch.name }
    /// An opened branch cannot be opened twice; as a base for a new branch it is fine.
    public var disabled: Bool
    public var note: String? { disabled ? "already open" : nil }
}

public enum PickerRows {
    /// Rows matching `query` (case-insensitive, any part of the name), in the host's order (newest first).
    public static func branches(_ list: [NativeBranchChoice], query: String, opening: Bool) -> [BranchRow] {
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        return list.filter { q.isEmpty || $0.name.lowercased().contains(q) }
            .map { BranchRow(branch: $0, disabled: opening && $0.checkedOut) }
    }

    /// Matches a number ("12" or "#12"), part of the title or the author.
    public static func items(_ list: [NativePickItem], query: String) -> [NativePickItem] {
        var q = query.trimmingCharacters(in: .whitespaces).lowercased()
        if q.hasPrefix("#") { q.removeFirst() }
        guard !q.isEmpty else { return list }
        return list.filter { String($0.number).hasPrefix(q) || $0.title.lowercased().contains(q) || $0.author.lowercased().contains(q) }
    }

    /// "#number title · author · age".
    public static func line(_ item: NativePickItem, now: Date = Date()) -> String {
        var parts = ["#\(item.number) \(item.title)"]
        if !item.author.isEmpty { parts.append(item.author) }
        if let d = item.updatedAt { parts.append(age(d, now: now)) }
        return parts.joined(separator: " \u{00B7} ")
    }

    public static func age(_ date: Date, now: Date = Date()) -> String {
        let s = max(0, Int(now.timeIntervalSince(date)))
        switch s {
        case ..<60: return "now"
        case ..<3600: return "\(s / 60)m"
        case ..<86400: return "\(s / 3600)h"
        case ..<(86400 * 60): return "\(s / 86400)d"
        default: return "\(s / (86400 * 30))mo"
        }
    }

    /// The one quiet line when GitHub is out of reach; nil when the list is usable.
    public static func unavailableLine(_ list: NativePickList) -> String? {
        guard !list.available else { return nil }
        let r = list.reason?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return r.isEmpty ? "GitHub isn\u{2019}t available for this pond." : r
    }
}

// MARK: New thread

public enum NewThreadRules {
    /// Start is on with a place, a model and words (an image alone is not a message), under the length cap, and
    /// when nothing is already starting.
    public static func canStart(text: String, hasPlace: Bool, hasModel: Bool, starting: Bool, connected: Bool = true) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return hasPlace && hasModel && connected && !starting && !t.isEmpty && t.count <= NewChatForm.maxLength
    }

    public static let startLabel = "Start duck"

    /// Only a Claude thread can hand work to other models; Codex never shows the option.
    public static func offersSplit(agent: NewChatAgent) -> Bool { agent == .claude }

    /// The `split` sent with the first message: nil unless the agent is Claude and a worker is named.
    /// `planFirst` is for a host-app workspace, which has no plan mode of its own to hold the changes; a native thread
    /// holds them through its permission mode.
    public static func split(agent: NewChatAgent, code: String?, run: String?, planFirst: Bool = false) -> WorkSplit? {
        guard offersSplit(agent: agent), code != nil || run != nil else { return nil }
        return WorkSplit(code: code, run: run, planFirst: planFirst ? true : nil)
    }
}

public enum QuickPlace {
    /// The place the quick panel and the menu-bar popup open on: the branch with the newest thread (`recentCwds`,
    /// newest first, from the sidebar), else the newest branch the host lists last. Archived branches never.
    public static func defaultWorkspace(recentCwds: [String], workspaces: [NativeWorkspace]) -> NativeWorkspace? {
        let live = workspaces.filter { $0.state != "archived" }
        for cwd in recentCwds {
            if let w = live.first(where: { $0.path == cwd }) { return w }
        }
        return live.last
    }
}

extension NativeNewChatForm {
    /// What the form will start a thread with, as a preset's setup is written.
    public var currentSetup: ChatSetup {
        ChatSetup(modelId: modelId, level: effort, code: agent == .claude ? splitCode : nil, run: agent == .claude ? splitRun : nil,
                  planFirst: agent == .claude && planFirst)
    }

    /// The presets as the Mac resolved them from the daemon's document, else the built-in ones the models back.
    var resolvedPresets: [ChatPreset: ChatSetup] {
        presetSetups.isEmpty ? ModelControl.resolvedSetups(models: models) : presetSetups
    }

    /// The one model control: its pill, rows and Custom panel (`ModelControl`). The view only draws it.
    public var modelControl: ModelControl {
        ModelControl(agent: agent, setup: currentSetup, choice: choice, models: models, setups: resolvedPresets, names: presetNames)
    }

    /// A row of the popover was picked. A preset or Codex sets everything it says (switching the agent when it must); Custom keeps what
    /// is set and lets the fields edit it.
    public mutating func choose(_ picked: ModelChoice) {
        switch picked {
        case .preset(let p):
            guard let s = resolvedPresets[p] else { return }
            if agent != .claude { choose(agent: .claude) }
            apply(setup: s, as: picked)
        case .codex:
            if agent != .codex { choose(agent: .codex) }
            guard let s = modelControl.setup(for: .codex) else { return }
            apply(setup: s, as: .codex)
        case .custom:
            choice = agent == .codex ? .codex : .custom
        }
        choiceMade = true
    }

    /// A Custom field changed: the whole new setup, from `ModelControl.setting…`.
    public mutating func edit(setup s: ChatSetup) {
        if let id = s.modelId, id != modelId { pick(modelId: id) }
        apply(setup: s, as: agent == .codex ? .codex : .custom)
        choiceMade = true
    }

    /// Balanced (or the first preset the models back) until a choice was made: the default a Pond without a remembered setup starts with.
    mutating func applyDefaultChoice() {
        guard !choiceMade, !modelPicked, !models.isEmpty else { return }
        if agent == .codex { choice = .codex; return }
        let presets = resolvedPresets
        if let p = ModelControl.presetOrder.first(where: { $0 == .balanced && presets[$0] != nil }) ?? ModelControl.presetOrder.first(where: { presets[$0] != nil }), let s = presets[p] {
            apply(setup: s, as: .preset(p))
        } else {
            choice = .custom
        }
    }

    /// A preset is a preset only while everything it sets is as it says; one edit (the role's model, plan first, a field) makes it Custom.
    mutating func reconcileChoice() {
        if agent == .codex { choice = .codex; return }
        if case .preset(let p) = choice, resolvedPresets[p] != currentSetup { choice = .custom }
    }

    /// The setup the Pond last started a Duck with (the daemon's `model-setup`). Only while the person has chosen nothing here yet.
    /// A preset is the preset as it is now; a Custom or Codex setup is the one remembered, checked against the models.
    public mutating func applyRemembered(_ r: RememberedSetup?) {
        guard let r, !choiceMade, let resolved = r.resolved(models: models) else { return }
        if resolved.agent != agent { choose(agent: resolved.agent) }
        var s = resolved.setup
        if case .preset(let p) = resolved.choice, let current = resolvedPresets[p] { s = current }
        apply(setup: s, as: resolved.choice)
        choiceMade = true
    }

    public var planFirst: Bool { mode == .plan }
    /// Plan first is Plan mode; turning it off leaves Plan for the new-thread default (Skip approvals), never Ask,
    /// and keeps any other mode the person picked.
    public mutating func set(planFirst on: Bool) {
        if on { mode = .plan } else if mode == .plan { mode = .skipApprovals }
    }
}
