import Foundation

/// What is installed on this Mac, found quietly when setup opens. Pure over its inputs so tests need no real home.
public struct AgentDetection: Sendable, Equatable {
    public var claudeCode: Bool
    public var codex: Bool
    /// Read for Settings › Conductor only; first run neither needs nor offers it.
    public var hostApp: Bool

    public init(claudeCode: Bool = false, codex: Bool = false, hostApp: Bool = false) {
        self.claudeCode = claudeCode; self.codex = codex; self.hostApp = hostApp
    }

    public var anyAgent: Bool { claudeCode || codex }

    public static func detect(home: String, pathDirs: [String], exists: (String) -> Bool) -> AgentDetection {
        func onPath(_ tool: String) -> Bool { pathDirs.contains { exists(($0 as NSString).appendingPathComponent(tool)) } }
        return AgentDetection(
            claudeCode: exists(home + "/.claude") || onPath("claude") || exists(home + "/.local/bin/claude"),
            codex: exists(home + "/.codex") || onPath("codex"),
            hostApp: exists("/Applications/Conductor.app") || exists(home + "/Applications/Conductor.app"))
    }
}

/// The six steps of first run, in the order the person meets them. Welcome and Done are the frame; Start Squeak
/// and Your agents are required; Account and Your phone can be skipped.
public enum SetupStage: String, CaseIterable, Sendable, Identifiable {
    case welcome, service, agents, account, phone, done
    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .welcome: "Welcome"
        case .service: "Start Squeak"
        case .agents: "Your agents"
        case .account: "Account"
        case .phone: "Your phone"
        case .done: "Done"
        }
    }

    /// Settings › Setup lists these; Welcome and Done are only the frame.
    public static let listed: [SetupStage] = [.service, .agents, .account, .phone]

    /// Nothing works without these two.
    public var isRequired: Bool { self == .service || self == .agents }

    public var canSkip: Bool { self == .account || self == .phone }

    /// Account and phone only exist with the hosted cloud.
    public var needsCloud: Bool { self == .account || self == .phone }
}

public enum SetupStageState: Sendable, Equatable { case done, skipped, todo }

/// What the flow remembers between launches.
public struct SetupProgress: Sendable, Equatable {
    public var skipped: Set<String>
    /// Stages seen finished once, so a later change in the facts (the session ended) never reopens them.
    public var completed: Set<String>
    /// "Get started" was pressed.
    public var started: Bool
    /// Done was reached, or the person had everything already.
    public var finished: Bool

    public init(skipped: Set<String> = [], completed: Set<String> = [], started: Bool = false, finished: Bool = false) {
        self.skipped = skipped; self.completed = completed; self.started = started; self.finished = finished
    }

    /// Old builds stored other step names under the same key (`connect`, `firstWin`, `away`); only this flow's
    /// stages count, so an old half-finished run resumes from the facts.
    public static func clean(_ raw: Set<String>) -> Set<String> {
        raw.intersection(SetupStage.allCases.map(\.rawValue))
    }
}

public enum ConnectAction: Sendable, Equatable { case service, hooks }

public enum ConnectRowState: Sendable, Equatable {
    case pending, working, done
    /// Stopped, with what to do about it.
    case failed(String)

    public var isFailed: Bool { if case .failed = self { true } else { false } }
}

public struct ConnectRow: Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    /// "Claude Code ✓  Codex ✓" on the hooks row; nil elsewhere.
    public var detail: String?
    public var state: ConnectRowState
}

/// Everything the flow reads, gathered by the app. The flow decides nothing else.
public struct SetupFlowFacts: Sendable, Equatable {
    public var setup: SetupFacts
    public var detection: AgentDetection
    public var hasActiveSession: Bool
    /// This Mac is signed in to a Squeak account.
    public var signedIn: Bool
    /// An iPhone or browser is paired (or signed in) and approved.
    public var phonePaired: Bool
    /// An action (service repair, hooks install) is running right now.
    public var connectBusy: Bool
    /// Invitations waiting for this account (Join / Decline), read from the cloud once signed in.
    public var pendingInvitations: Int
    /// Ponds this person made themselves (not shared with them).
    public var ownPonds: Int
    /// Ponds of other people this account is a Member or Viewer of.
    public var joinedPonds: Int
    /// The daemon's hosted cloud is on (`/state.cloud`). Off, there is no account and no phone to set up.
    public var cloud: Bool

    public init(setup: SetupFacts = SetupFacts(), detection: AgentDetection = AgentDetection(), hasActiveSession: Bool = false,
                signedIn: Bool = false, phonePaired: Bool = false, connectBusy: Bool = false,
                pendingInvitations: Int = 0, ownPonds: Int = 0, joinedPonds: Int = 0, cloud: Bool = true) {
        self.cloud = cloud
        self.setup = setup; self.detection = detection; self.hasActiveSession = hasActiveSession
        self.signedIn = signedIn; self.phonePaired = phonePaired; self.connectBusy = connectBusy
        self.pendingInvitations = pendingInvitations; self.ownPonds = ownPonds; self.joinedPonds = joinedPonds
    }
}

/// Where a person's first launch starts (docs/spec.md "Invited without Squeak"): someone who came from an invitation has no use
/// for the background service, agents or hooks yet, so they sign in, see their Invitations and are in the Pond.
public enum SetupEntry: Sendable, Equatable {
    /// First launch, signed out: sign in before anything else.
    case signIn
    /// Signed in with an invitation waiting (or a Pond they joined) and no Pond of their own: the Invitations first, no other setup.
    case invitations
    /// The ordinary first run.
    case setup
}

/// First run's order, detection, states, resume and what counts as done. It runs nothing: each screen calls
/// the app's existing actions (daemon repair, hooks install, the account and channel models).
public struct SetupFlow: Sendable, Equatable {
    public let facts: SetupFlowFacts
    public let progress: SetupProgress

    public init(_ facts: SetupFlowFacts, progress: SetupProgress = SetupProgress()) {
        self.facts = facts; self.progress = progress
    }

    public var stages: [SetupStage] { SetupStage.allCases.filter { facts.cloud || !$0.needsCloud } }

    /// The steps Settings' "Finish setting up" card counts: without the cloud there is no account or phone step.
    public var listedStages: [SetupStage] { SetupStage.listed.filter { facts.cloud || !$0.needsCloud } }

    // MARK: Service and agents

    private var hooksInstalled: Bool { facts.setup.hooks?.state == .installed }
    public var serviceRunning: Bool { facts.setup.service == .running }
    /// macOS has Squeak's background item switched off: the step asks for it before anything starts.
    public var serviceNeedsApproval: Bool { facts.setup.service == .needsApproval }

    /// The person already has a working Squeak: the service answers and the hooks are in (an install from before hooks
    /// became the external-agent add-ons'). A new person without hooks still sees Welcome; hooks no longer hold any step.
    public var isReturning: Bool { serviceRunning && hooksInstalled }

    /// The service runs. Hooks are optional now (only the "(external)" add-ons use them), so they never hold the step.
    public var connectReady: Bool { serviceRunning }

    /// The agents to name: those found here, else those the daemon's reading found.
    public var agentsFound: [String] {
        var out: [String] = []
        let h = facts.setup.hooks
        if facts.detection.claudeCode || h?.claude.settingsFound == true { out.append("Claude Code") }
        if facts.detection.codex || h?.codex.agentsFound == true { out.append("Codex") }
        return out
    }

    public func isHooked(_ name: String) -> Bool {
        guard let h = facts.setup.hooks else { return false }
        if h.state == .installed { return true }
        return name == "Claude Code" ? h.claude.hooksInstalled : h.codex.askFormat
    }

    public var serviceRow: ConnectRow {
        let state: ConnectRowState
        switch facts.setup.service {
        case .running: state = .done
        case .failed(let why): state = .failed(why.isEmpty ? "The service didn't start. Try again." : why)
        case .unavailable: state = .failed("This build carries no background service. Start one with squeakd start.")
        case .installing: state = .working
        case .needsApproval: state = .pending
        case .checking, .notInstalled: state = facts.connectBusy ? .working : .pending
        }
        return ConnectRow(id: "service", title: "Background service", detail: nil, state: state)
    }

    public var hooksRow: ConnectRow {
        let s = facts.setup
        let names = agentsFound
        if names.isEmpty {
            return ConnectRow(id: "hooks", title: "Claude Code or Codex", detail: nil,
                              state: .failed("No agent found. Install Claude Code or Codex, then check again."))
        }
        let state: ConnectRowState
        if hooksInstalled { state = .done }
        else if let p = s.hooksProblem, !p.isEmpty { state = .failed(p) }
        else if s.hooks?.state == .error || s.hooks?.state == .unknown {
            let m = s.hooks?.message ?? ""
            state = .failed(m.isEmpty ? "Squeak couldn't read the agent settings. Try again." : m)
        }
        else if facts.connectBusy && serviceRunning { state = .working }
        else { state = .pending }
        let detail = names.map { "\($0) \(isHooked($0) ? "✓" : "…")" }.joined(separator: "  ")
        return ConnectRow(id: "hooks", title: "Agent hooks", detail: detail, state: state)
    }

    public var connectRows: [ConnectRow] { [serviceRow, hooksRow] }

    /// What to run next. Each action runs once per press (`attempted`); a failure stops the run and waits for the person.
    public func nextConnectAction(attempted: Set<ConnectAction>) -> ConnectAction? {
        let s = facts.setup
        if facts.connectBusy { return nil }
        if !serviceRunning {
            if case .installing = s.service { return nil }
            if s.service == .needsApproval { return nil }
            return attempted.contains(.service) ? nil : .service
        }
        return nil
    }

    // MARK: Stages

    private func factsDone(_ s: SetupStage) -> Bool {
        switch s {
        case .welcome: progress.started || isReturning
        case .service: serviceRunning
        case .agents: serviceRunning
        case .account: facts.signedIn
        case .phone: facts.phonePaired
        case .done: progress.finished
        }
    }

    public func isDone(_ s: SetupStage) -> Bool { factsDone(s) || progress.completed.contains(s.rawValue) }

    public func state(_ s: SetupStage) -> SetupStageState {
        if isDone(s) { return .done }
        if s.canSkip, progress.skipped.contains(s.rawValue) { return .skipped }
        return .todo
    }

    /// Where a first run or a resume starts: the first screen neither done nor skipped. Someone who already has
    /// a working Squeak, or who finished once, goes straight to Done.
    public var startStage: SetupStage {
        if progress.finished || isReturning { return .done }
        if entry == .signIn { return .account }
        return stages.first { $0 != .done && state($0) == .todo } ?? .done
    }

    public func next(after s: SetupStage) -> SetupStage? {
        guard let i = stages.firstIndex(of: s), i + 1 < stages.count else { return nil }
        return stages[i + 1]
    }

    /// Every screen has a Back except Welcome (nothing before it).
    public func previous(before s: SetupStage) -> SetupStage? {
        guard let i = stages.firstIndex(of: s), i > 0 else { return nil }
        return stages[i - 1]
    }

    /// A required step moves on only once it worked; Your agents also lets someone with no agent installed
    /// go on, since it only explains then.
    public func canContinue(_ s: SetupStage) -> Bool {
        switch s {
        case .service: serviceRunning
        case .agents: connectReady
        default: true
        }
    }

    /// Whether Esc may leave the window: never in the middle of a required step.
    public func canDismiss(_ s: SetupStage) -> Bool { !(s.isRequired && !canContinue(s)) }

    /// What the Settings sidebar's "Finish setting up" card (`SetupCard`) offers: neither done nor skipped-and-left.
    public var openStages: [SetupStage] { setupWaits ? [] : listedStages.filter { state($0) != .done } }

    // MARK: Invited first

    /// A first launch only: anyone who pressed Get started, finished, or already runs Squeak keeps the ordinary flow, so an
    /// update or a later invitation never moves setup under them.
    private var isFirstLaunch: Bool { !(progress.started || progress.finished || isReturning) }

    /// Signed out: sign in first. Signed in with an invitation waiting, or in a Pond someone shared, and no Pond of their own:
    /// the Invitations come before any other setup, which waits until they make a Pond of their own. Otherwise the ordinary flow.
    public var entry: SetupEntry {
        guard isFirstLaunch, facts.cloud else { return .setup }
        guard facts.signedIn else { return .signIn }
        let invited = facts.pendingInvitations > 0 || facts.joinedPonds > 0
        return invited && facts.ownPonds == 0 ? .invitations : .setup
    }

    /// The rest of setup (service, agents, hooks, phone, the "Finish setting up" card) is not offered yet.
    public var setupWaits: Bool { entry == .invitations }

    // MARK: Persistence helpers

    public static func skipping(_ s: SetupStage, in set: Set<String>) -> Set<String> {
        s.canSkip ? set.union([s.rawValue]) : set
    }

    public static func unskipping(_ s: SetupStage, in set: Set<String>) -> Set<String> { set.subtracting([s.rawValue]) }

    /// Stages the facts show finished right now and `progress` does not yet remember.
    public var newlyCompleted: Set<String> {
        Set(listedStages.filter(factsDone).map(\.rawValue)).subtracting(progress.completed)
    }
}

/// Where Squeak for Web lives, for the "sign in at ..." line and its Copy button.
public enum WebAppLink {
    /// Where Squeak for Web lives when no relay address is known: the current Catalyst app URL.
    public static let fallbackBase = "https://squeak-60083782173.development.catalystserverless.in/app/index.html"

    /// The page the link opens: the hosted relay's own `<origin>/app/index.html` (from the daemon's `signInUrl`), else the fallback.
    /// `webUrl` (the daemon's `hosted.webUrl`, the web app's own home) wins when it is https; the daemon sends it only when hosted.
    public static func base(signInUrl: String?, webUrl: String? = nil) -> String {
        if let webUrl, let w = URLComponents(string: webUrl), w.scheme == "https", let host = w.host, !host.isEmpty {
            return "https://\(host)\(w.port.map { ":\($0)" } ?? "")" + (w.path.isEmpty || w.path == "/" ? "/" : w.path)
        }
        guard let signInUrl, let c = URLComponents(string: signInUrl), c.scheme == "https", let host = c.host, !host.isEmpty else { return fallbackBase }
        return "https://\(host)\(c.port.map { ":\($0)" } ?? "")/app/index.html"
    }

    /// The address without the scheme, for "sign in at …".
    public static func address(signInUrl: String?, webUrl: String? = nil) -> String {
        base(signInUrl: signInUrl, webUrl: webUrl).replacingOccurrences(of: "https://", with: "")
    }
}

/// The Telegram guide's five steps; `current` is the one to act on, from what is already true.
public enum TelegramStep: Int, CaseIterable, Sendable {
    case openBotFather, createBot, copyToken, sendMessage, test

    public var title: String {
        switch self {
        case .openBotFather: "Open BotFather"
        case .createBot: "Send /newbot and pick a name"
        case .copyToken: "Copy the token it gives you"
        case .sendMessage: "Send your new bot any message"
        case .test: "Save and send a test card"
        }
    }

    public static func current(botFatherOpened: Bool, tokenReady: Bool, chatLinked: Bool) -> TelegramStep {
        if chatLinked { return .test }
        if tokenReady { return .sendMessage }
        return botFatherOpened ? .copyToken : .openBotFather
    }
}
