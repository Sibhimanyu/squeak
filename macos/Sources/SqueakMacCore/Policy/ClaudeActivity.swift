import Foundation

/// Whether Claude itself is doing something in a chat, or only its ducklings (subagents) are. The one definition every
/// surface reads: the chat's running row, the stop button, the composer, the sidebar, the dashboard and the tab marks.
///
///  - `claude`: any running thought, tool call, wait or reply being written, or a turn pressed and not yet running.
///  - `ducklingsOnly`: every running step of the current turn is a duckling (an Agent/Task call whose duckling is running),
///    so Claude is blocked on it (`turnOpen`, a foreground duckling), or the turn has ended and ducklings or helpers remain.
///  - `none`: nothing is running.
public enum ClaudeActivity: Equatable, Sendable {
    case claude
    case ducklingsOnly(turnOpen: Bool)
    case none

    public var claudeIsActive: Bool { self == .claude }
    public var onlyDucklings: Bool { if case .ducklingsOnly = self { true } else { false } }
    /// Claude's turn is still open although only a duckling works: a foreground duckling it waits on.
    public var turnOpen: Bool { self == .ducklingsOnly(turnOpen: true) }

    /// What the chat is doing, from the daemon's own words: `chatStatus.working` says something works, and the host's
    /// `ducklings.onlyDucklings` says Claude waits on a foreground duckling (`hostDucklingsOnly`). A row with no
    /// `chatStatus` (not ruled on yet) reads as nothing running.
    public static func of(_ s: HostSession) -> ClaudeActivity {
        guard s.chatStatus.working else { return .none }
        guard s.state == .working else { return .ducklingsOnly(turnOpen: false) }
        return s.hostDucklingsOnly == true ? .ducklingsOnly(turnOpen: true) : .claude
    }

    /// A Squeak chat the host calls working while only a duckling it waits on works is read as ready with ducklings at
    /// work: no running row, no Stop, a still mark, a normal composer that queues or steers (`turnOpen`). Anything else
    /// is returned as it came.
    public static func apply(to s: HostSession, activity: ClaudeActivity) -> HostSession {
        guard s.source == .squeak, s.state == .working, activity.turnOpen else { return s }
        var out = s
        out.state = .finished
        out.turnOpen = true
        return out
    }

    /// The pipeline's step: every chat uses the host's flag.
    public static func apply(_ sessions: [HostSession]) -> [HostSession] {
        guard sessions.contains(where: { $0.source == .squeak && of($0).turnOpen }) else { return sessions }
        return sessions.map { apply(to: $0, activity: of($0)) }
    }
}

/// Everything the open chat's screens read once the activity is known: the same functions the views call, so a replay
/// test asserts what the window draws. `make` is what `SessionDetail` composes from its parts.
public struct DucklingSurface: Equatable, Sendable {
    public var activity: ClaudeActivity
    /// The host's row as every list reads it (`ClaudeActivity.apply`).
    public var session: HostSession
    public var dock: ChatDock.Resolved
    public var placeholder: String
    public var mark: ChatMark?

    /// The running row (glyph, clock, "Working…").
    public var showsRunningRow: Bool { dock.showsRow }
    /// The composer's big stop button.
    public var stopInComposer: Bool { dock.canStop }
    /// The quiet Stop on the ducklings bar: only while Claude's turn waits on a foreground duckling.
    public var stopOnBar: Bool { session.turnOpen == true }
    /// A message is queued or steered (Claude is mid-turn), not started as a new turn.
    public var queuesAndSteers: Bool { session.state == .working || session.turnOpen == true }
    /// The sidebar, dashboard and tab mark: a ducklings-at-work mark that is still (`quiet`), never the moving glyph.
    public var markIsStill: Bool { mark?.kind == .working && mark?.quiet == true }

    public static func make(
        timeline: TurnTimeline, host: HostSession, agent: String = "Claude", model: String? = nil, now: Date = Date(), duck: String? = nil
    ) -> DucklingSurface {
        let turn = timeline.current ?? timeline.turns.last
        let activity = ClaudeActivity.of(host)
        let session = ClaudeActivity.apply(to: host, activity: activity)
        let steps = turn.map { TimelineSteps.activity(of: $0, now: now) } ?? []
        let dock = ChatDock.resolve(
            drawnState: session.state, messages: [], awaitingApproval: false, backgroundCount: host.backgroundCount ?? 0,
            backgroundWaiting: false, hostStatus: host.state == .working ? "working" : "idle", hostBackgroundCount: host.backgroundCount,
            optimistic: false, hostOwnsState: true, hasStopRoute: true, activity: steps, model: model, ducklings: host.ducklings,
            turnOpen: session.turnOpen == true, chatStatus: host.chatStatus, now: now)
        let phase: ComposerPhase = session.state == .working || session.turnOpen == true ? .working : .idle
        return DucklingSurface(
            activity: activity, session: session, dock: dock,
            placeholder: ComposerPrompt.placeholder(agent: agent, workspace: nil, phase: phase, waitingOnDuckling: session.turnOpen == true, duck: duck),
            mark: ChatMark.of(session, unread: false))
    }
}
