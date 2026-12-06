import Foundation
import SqueakMacCore

/// What the chat page's child views (transcript, bottom bar, live row, tasks) each need to know about the chat, in one place so
/// the rules are not copied. A plain value built where it is read: every property reads only the `AppModel` state its own name
/// needs, so a view that asks for `canStop` or `sendBlock` does not depend on the transcript or the steps. Only `dock` reads
/// the messages and the steps, and it is resolved once per distinct input set (`ChatDockMemo`), not once per read.
@MainActor
struct ChatPageFacts {
    let model: AppModel
    let session: HostSession
    let chat: ChatView?

    var isNative: Bool { session.source == .squeak }
    var agent: String { SessionText.agentName(session.agent) ?? "Agent" }
    /// Whether the chat reads working: the daemon's status, or the press of Send (`OptimisticWork`), so the live
    /// row, Stop and the composer's ↵ / ⌘↵ routing never wait for the host's first word.
    var liveWorking: Bool { model.effectiveWorking(session) }
    /// The gate twin of `liveWorking`: the turn is running, including a stalled or looping one (`chatStatus.busy`).
    var liveInFlight: Bool { model.effectiveTurnInFlight(session) }
    /// The status as the timeline and dock take it, built from `chatStatus` (`HostSession.drawnState`).
    var shownState: SessionState { session.drawnState(working: liveWorking) }
    /// The card a Squeak-run chat waits on, once the host has said what it is.
    var nativeCard: NativeCard? { isNative ? chat?.card : nil }
    var sendBlock: String? { NativeChatNotice.sendBlock(session) }
    /// While the agent is mid-turn a message is either queued behind the turn or steered into it.
    /// Claude's turn is also open while it waits on a foreground duckling (`session.turnOpen`): the chat reads as ready,
    /// but a message is queued or steered into that turn.
    var working: Bool { liveInFlight || session.turnOpen == true }
    var hasStopRoute: Bool { session.hostSessionId != nil || isNative }
    var canStop: Bool { ChatDock.canStop(drawnState: shownState, hasStopRoute: hasStopRoute) }
    /// The chat's background helpers: what the session carries, else the host's record while the chat is open.
    var ducklings: DucklingSet? { session.ducklings ?? chat?.info?.ducklings }
    private var awaitingApproval: Bool { session.awaitingApproval == true || nativeCard?.kind == .approval }
    /// The daemon's status for the dock, with Send's optimistic "working" until the daemon reports (`OptimisticWork`).
    private var dockStatus: ChatStatus {
        liveWorking && !session.chatStatus.working
            ? ChatStatus(working: true, busy: true, recent: session.chatStatus.recent, ducklingsRunning: session.chatStatus.ducklingsRunning)
            : session.chatStatus
    }
    /// The model this chat runs, named: Squeak's own chat from its host, any other from the daemon's session (nil when unknown).
    private var chatModelName: String? {
        let name = isNative ? chat?.info.map { ModelNames.label($0.model, in: model.chatModels) } : model.chatExtras?.model
        return name.flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The dock's one line, the working row and Stop (`ChatDock`: one rule the replay tests read too). Reads the messages and the
    /// steps; resolved once per change of its inputs (`ChatDockMemo`).
    var dock: ChatDock.Resolved {
        let info = chat?.info
        return model.chatCaches.caches(for: session.key).dock.resolve(
            drawnState: shownState, messages: model.displayMessages, awaitingApproval: awaitingApproval,
            backgroundCount: session.backgroundCount ?? 0, backgroundWaiting: session.backgroundWaiting == true,
            hostStatus: info?.status, hostBackgroundCount: info?.backgroundCount, optimistic: model.optimistic[session.key]?.isLive(at: Date()) == true,
            hostOwnsState: isNative, hasStopRoute: hasStopRoute,
            activity: model.activity, model: chatModelName, ducklings: ducklings, turnOpen: session.turnOpen == true,
            chatStatus: dockStatus)
    }

    /// "Ready · 2 ducklings running" for the composer card's status line: the dock's rule without the messages and steps.
    var readyLine: String? {
        ChatDock.readyLine(
            drawnState: shownState, awaitingApproval: awaitingApproval, backgroundCount: session.backgroundCount ?? 0,
            backgroundWaiting: session.backgroundWaiting == true, ducklings: ducklings, turnOpen: session.turnOpen == true,
            chatStatus: dockStatus)
    }

    /// The agent's last message, when it is the last thing in the chat and the chat needs you.
    var needsYouMessageID: String? {
        guard !liveInFlight, session.chatStatus.needsYou?.reason != .failed, let last = model.displayMessages.last, last.role == .assistant else { return nil }
        return last.id
    }

    func stop() { Task { if isNative { await model.nativeInterrupt(session) } else { await model.stopChat(session) } } }
}
