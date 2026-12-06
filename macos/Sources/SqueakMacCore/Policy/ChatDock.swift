import Foundation

/// What the dock under a chat's transcript says and offers, decided apart from the view so the replay harness and the
/// view read the same answer: whether the working row draws, its words, whether Stop is there.
public enum ChatDock {
    public struct Resolved: Equatable, Sendable {
        public var indicator: ChatIndicator
        /// The transcript's own sense of "a turn is running" (steps listed live, folds held back, footers).
        public var isWorking: Bool
        /// The chat's state (the host's word, or the Mac's own from the press of Send) is working.
        public var working: Bool
        /// The live row (glyph, clock, Stop) is drawn.
        public var showsRow: Bool
        /// The row's words ("Working… · Opus 5.5"), nil when the chat is idle.
        public var line: String?
        public var canStop: Bool
        /// "Ready · 2 ducklings running": the status line of an idle chat whose helpers still run. Never the working row.
        public var readyLine: String?
    }

    /// Whether Stop is offered: the chat is working and has a stop route. Needs neither messages nor activity, so the
    /// composer reads this instead of a whole `resolve`.
    public static func canStop(drawnState: SessionState, hasStopRoute: Bool) -> Bool { drawnState == .working && hasStopRoute }

    /// The idle chat's "Ready · 2 ducklings running" line, from the same rule as `resolve` but without the messages and
    /// activity it does not use: the composer card's status line reads this and so does not re-run on every event.
    public static func readyLine(
        drawnState: SessionState, awaitingApproval: Bool, backgroundCount: Int, backgroundWaiting: Bool,
        ducklings: DucklingSet?, turnOpen: Bool, chatStatus: ChatStatus?
    ) -> String? {
        let speaks = DucklingRules.hostSpeaks(ducklings)
        let indicator = ChatIndicator.resolve(
            state: drawnState, awaitingApproval: awaitingApproval, backgroundCount: speaks ? 0 : backgroundCount,
            backgroundWaiting: speaks ? false : backgroundWaiting, sending: false)
        let running = max(chatStatus?.ducklingsRunning ?? 0, ducklings?.running ?? 0)
        return drawnState == .working || indicator.isActive ? nil : DucklingWords.readyLine(running: running, turnOpen: turnOpen)
    }

    /// - `hostOwnsState`: the host reports the chat's status itself (a Squeak chat). Its word, and the Mac's own from the
    ///   press of Send (`OptimisticWork`), are the whole truth: a chat the host calls idle is not "starting" just
    ///   because the newest message is the person's. That guess (a send within 3 minutes with no reply yet) is for
    ///   sources that cannot say, and it kept a stopped chat "Working…" for three minutes.
    public static func resolve(
        drawnState: SessionState, messages: [ChatMessage], awaitingApproval: Bool, backgroundCount: Int, backgroundWaiting: Bool,
        hostStatus: String?, hostBackgroundCount: Int?, optimistic: Bool, hostOwnsState: Bool, hasStopRoute: Bool,
        activity: [ActivityStep], model: String?, ducklings: DucklingSet? = nil, turnOpen: Bool = false,
        chatStatus: ChatStatus? = nil, now: Date = Date()
    ) -> Resolved {
        // A host that reports ducklings says its helpers never hold the thread: its turn is over, the chat is Ready,
        // a send starts a new turn at once. Only a source that cannot say keeps the old "waiting for background tasks".
        let speaks = DucklingRules.hostSpeaks(ducklings)
        let backgroundCount = speaks ? 0 : backgroundCount
        let backgroundWaiting = speaks ? false : backgroundWaiting
        let hostBackgroundCount = speaks ? nil : hostBackgroundCount
        let indicator = ChatIndicator.resolve(
            state: drawnState, awaitingApproval: awaitingApproval, backgroundCount: backgroundCount,
            backgroundWaiting: backgroundWaiting, sending: false)
        let isWorking = hostOwnsState ? drawnState == .working : ChatTimeline.isWorking(messages: messages, state: drawnState, now: now)
        // The host still calls the chat working while Claude waits on a foreground duckling: that is the duckling's work,
        // drawn by the ducklings bar, never a Working row (`ClaudeActivity`).
        let hostSays = turnOpen ? optimistic : ChatLiveness.showsWorkingLine(
            indicatorActive: false, isWorking: false, hostStatus: hostStatus, backgroundCount: hostBackgroundCount, optimistic: optimistic)
        let working = drawnState == .working
        // The agent itself is busy while its ducklings run: say so, so the helpers are not read as what holds the chat.
        // The step label ("writing") says what the Duck's own turn does, so it shows only while the daemon says that turn is open.
        let stepsOpen = chatStatus?.turnOpen ?? true
        let running = max(chatStatus?.ducklingsRunning ?? 0, ducklings?.running ?? 0)
        let line = indicator.line(workingLabel: ChatTimeline.workingLabel(stepsOpen ? activity : []), model: model, waiting: NativeLiveState.waitingLine(activity)).map { base in
            working ? DucklingWords.workingLine(base, running: running) : base
        }
        return Resolved(
            indicator: indicator, isWorking: isWorking, working: working, showsRow: indicator.isActive || isWorking || hostSays,
            line: line,
            canStop: working && hasStopRoute,
            readyLine: working || indicator.isActive ? nil : DucklingWords.readyLine(running: running, turnOpen: turnOpen))
    }
}

/// `ChatDock.resolve` once per distinct set of inputs. A chat page reads the dock from several views and several times a
/// pass; the answer only moves when an input does, so the first read computes and the rest return it. Inputs are compared
/// whole (an array that is the same buffer compares in O(1)); `now` only matters to a source that guesses from the clock
/// (not `hostOwnsState`), so it enters the key in 5 s steps. `computeCount` lets a test prove it.
public final class ChatDockMemo {
    public private(set) var computeCount = 0
    public private(set) var hitCount = 0
    private var key: Key?
    private var cached: ChatDock.Resolved?

    private struct Key: Equatable {
        var drawnState: SessionState
        var messages: [ChatMessage]
        var awaitingApproval: Bool
        var backgroundCount: Int
        var backgroundWaiting: Bool
        var hostStatus: String?
        var hostBackgroundCount: Int?
        var optimistic: Bool
        var hostOwnsState: Bool
        var hasStopRoute: Bool
        var activity: [ActivityStep]
        var model: String?
        var ducklings: DucklingSet?
        var turnOpen: Bool
        var chatStatus: ChatStatus?
        var nowBucket: Int
    }

    public init() {}

    public func resolve(
        drawnState: SessionState, messages: [ChatMessage], awaitingApproval: Bool, backgroundCount: Int, backgroundWaiting: Bool,
        hostStatus: String?, hostBackgroundCount: Int?, optimistic: Bool, hostOwnsState: Bool, hasStopRoute: Bool,
        activity: [ActivityStep], model: String?, ducklings: DucklingSet? = nil, turnOpen: Bool = false,
        chatStatus: ChatStatus? = nil, now: Date = Date()
    ) -> ChatDock.Resolved {
        let k = Key(
            drawnState: drawnState, messages: messages, awaitingApproval: awaitingApproval, backgroundCount: backgroundCount,
            backgroundWaiting: backgroundWaiting, hostStatus: hostStatus, hostBackgroundCount: hostBackgroundCount, optimistic: optimistic,
            hostOwnsState: hostOwnsState, hasStopRoute: hasStopRoute, activity: activity, model: model, ducklings: ducklings,
            turnOpen: turnOpen, chatStatus: chatStatus, nowBucket: hostOwnsState ? 0 : Int(now.timeIntervalSince1970 / 5))
        if let cached, k == key { hitCount += 1; return cached }
        computeCount += 1
        let r = ChatDock.resolve(
            drawnState: drawnState, messages: messages, awaitingApproval: awaitingApproval, backgroundCount: backgroundCount,
            backgroundWaiting: backgroundWaiting, hostStatus: hostStatus, hostBackgroundCount: hostBackgroundCount, optimistic: optimistic,
            hostOwnsState: hostOwnsState, hasStopRoute: hasStopRoute, activity: activity, model: model, ducklings: ducklings,
            turnOpen: turnOpen, chatStatus: chatStatus, now: now)
        key = k
        cached = r
        return r
    }
}
