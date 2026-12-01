import Foundation

/// The few questions the app model asks of a chat, answered from the daemon's `chatStatus` and nothing else
/// (docs/specs/01-chat-status.md). A row with no `chatStatus` (the daemon has not ruled on it) is not working, waits on nobody and
/// has no recent reply: it draws as nothing.
public extension HostSession {
    /// Something works on this chat: a turn, or a helper the daemon counts.
    /// For drawing the glyph and the word; a gate must read `isTurnInFlight`.
    var isWorkingNow: Bool { chatStatus?.working == true }

    /// A turn runs on this chat, even one the daemon calls stalled or looping (`working` false, `busy` true). Use it for
    /// gates and the send-vs-queue choice; `isWorkingNow` stays for drawing.
    var isTurnInFlight: Bool { chatStatus?.busy == true }

    /// The daemon says this chat needs the person for any reason, a failure not yet seen included: what the attention count,
    /// the duck and the menu-bar mark count.
    var needsYouNow: Bool { chatStatus?.needsYou != nil }

    /// The chat waits on the person (approval, answer, plan, a looping step or a stalled turn). A failure the person has
    /// not seen is not this: it has its own list (`NeedsYou.failureCounts`).
    var waitsOnPerson: Bool {
        guard let reason = chatStatus?.needsYou?.reason else { return false }
        return reason != .failed
    }

    /// The chat is held on something the person answers in the chat: an approval, an answer or a plan.
    var isBlockedOnAsk: Bool {
        switch chatStatus?.needsYou?.reason {
        case .approval?, .question?, .plan?: true
        default: false
        }
    }

    /// The state the chat view hands the timeline and the dock, built from `chatStatus` and the working read the view
    /// already has (the daemon's word, or Send's overlay): working, else failed, else waiting, else idle.
    func drawnState(working: Bool) -> SessionState {
        if working { return .working }
        switch chatStatus?.needsYou?.reason {
        case nil: return .idle
        case .failed?: return .error
        default: return .blocked
        }
    }

    /// A chat whose latest reply the menu may preview: not working, not waiting, inside the daemon's recent window
    /// and touched within `within` seconds of `now`.
    func hasRecentReply(now: Date, within: TimeInterval) -> Bool {
        guard let status = chatStatus, !status.working, status.recent, !waitsOnPerson else { return false }
        return now.timeIntervalSince(lastActivityAt ?? .distantPast) < within
    }
}

public extension OptimisticWork {
    /// Whether the chat reads working: the daemon's word, or the press of Send until the daemon's next row
    /// (the same overlay every list draws).
    func isWorking(_ s: HostSession, now: Date) -> Bool {
        OptimisticWork.overlay([s], work: [s.key: self], now: now)[0].isWorkingNow
    }

    /// Whether a turn runs on the chat once the Send overlay is applied (the overlay keeps `busy` true).
    func isTurnInFlight(_ s: HostSession, now: Date) -> Bool {
        OptimisticWork.overlay([s], work: [s.key: self], now: now)[0].isTurnInFlight
    }
}

/// The send-vs-queue choice, pure so a test can hold it.
public enum SendDecision {
    /// A press of Send lands mid-turn (queue or steer) when a turn runs, stalled or looping included, or the host says one is open.
    public static func midTurn(inFlight: Bool, turnOpen: Bool?) -> Bool { inFlight || turnOpen == true }
}
