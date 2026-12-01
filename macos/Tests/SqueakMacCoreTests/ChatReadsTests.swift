import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct ChatReadsTests {
    private let key = SessionKey(provider: "squeak", hostSessionId: "a")
    private let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func noStatusReadsAsNothing() {
        let s = HostSession(key: key, state: .blocked, lastActivityAt: now)
        #expect(!s.isWorkingNow && !s.waitsOnPerson && !s.isBlockedOnAsk)
        #expect(!s.hasRecentReply(now: now, within: 3600))
    }

    @Test func workingIsTheDaemonsWordNotTheState() {
        #expect(HostSession(key: key, state: .finished).saying(.workingNow).isWorkingNow)
        #expect(!HostSession(key: key, state: .working).saying(.quiet).isWorkingNow)
    }

    @Test func drawnStateIsBuiltFromTheStatusAndTheWorkingRead() {
        let s = HostSession(key: key, state: .working)
        #expect(s.drawnState(working: true) == .working)
        #expect(s.drawnState(working: false) == .idle)
        #expect(HostSession(key: key, state: .idle).saying(.needs(.approval)).drawnState(working: false) == .blocked)
        #expect(HostSession(key: key, state: .idle).saying(.needs(.stalled)).drawnState(working: false) == .blocked)
        #expect(HostSession(key: key, state: .idle).saying(.needs(.failed)).drawnState(working: false) == .error)
        #expect(HostSession(key: key, state: .idle).saying(.needs(.approval)).drawnState(working: true) == .working)
        #expect(HostSession(key: key, state: .blocked).drawnState(working: false) == .idle)
    }

    @Test func waitingCoversEveryReasonButFailed() {
        for r in [ChatStatus.Reason.approval, .question, .plan, .looping, .stalled] {
            #expect(HostSession(key: key, state: .idle).saying(.needs(r)).waitsOnPerson, "\(r)")
        }
        #expect(!HostSession(key: key, state: .error).saying(.needs(.failed)).waitsOnPerson)
    }

    @Test func needsYouNowCountsFailuresAndNeedsAStatus() {
        #expect(HostSession(key: key, state: .error).saying(.needs(.failed)).needsYouNow)
        #expect(HostSession(key: key, state: .idle).saying(.needs(.stalled)).needsYouNow)
        #expect(!HostSession(key: key, state: .blocked).saying(.quiet).needsYouNow)
        #expect(!HostSession(key: key, state: .blocked).needsYouNow)
    }

    @Test func blockedOnAskIsApprovalAnswerOrPlan() {
        for r in [ChatStatus.Reason.approval, .question, .plan] { #expect(HostSession(key: key, state: .idle).saying(.needs(r)).isBlockedOnAsk) }
        for r in [ChatStatus.Reason.looping, .stalled, .failed] { #expect(!HostSession(key: key, state: .blocked).saying(.needs(r)).isBlockedOnAsk) }
        #expect(!HostSession(key: key, state: .blocked).saying(.quiet).isBlockedOnAsk)
    }

    @Test func recentReplyWindow() {
        let fresh = HostSession(key: key, state: .finished, lastActivityAt: now.addingTimeInterval(-60)).saying(.quiet)
        #expect(fresh.hasRecentReply(now: now, within: 3600))
        #expect(!fresh.hasRecentReply(now: now, within: 30))
        let old = HostSession(key: key, state: .finished, lastActivityAt: now.addingTimeInterval(-7200)).saying(.quiet)
        #expect(!old.hasRecentReply(now: now, within: 3600))
        let stale = ChatStatus(working: false, busy: false, needsYou: nil, recent: false)
        #expect(!HostSession(key: key, state: .finished, lastActivityAt: now).saying(stale).hasRecentReply(now: now, within: 3600))
        #expect(!HostSession(key: key, state: .finished, lastActivityAt: now).saying(.workingNow).hasRecentReply(now: now, within: 3600))
        #expect(!HostSession(key: key, state: .finished, lastActivityAt: now).saying(.needs(.question)).hasRecentReply(now: now, within: 3600))
        // An unseen failure keeps its preview.
        #expect(HostSession(key: key, state: .error, lastActivityAt: now).saying(.needs(.failed)).hasRecentReply(now: now, within: 3600))
    }

    @Test func sendReadsWorkingAtOnceOverAQuietRow() {
        var work = OptimisticWork()
        work.begin(at: now)
        let quiet = HostSession(key: key, state: .finished).saying(.quiet)
        #expect(work.isWorking(quiet, now: now.addingTimeInterval(1)))
        #expect(!OptimisticWork().isWorking(quiet, now: now))
        // Past the cap the host's word is back.
        #expect(!work.isWorking(quiet, now: now.addingTimeInterval(OptimisticWork.cap + 1)))
        // A row waiting on the person is not overridden.
        let waiting = HostSession(key: key, state: .blocked).saying(.needs(.approval))
        #expect(!work.isWorking(waiting, now: now.addingTimeInterval(1)))
    }

    // A stalled or looping turn is not "working" (the daemon draws it as needing you) but it still runs: Send must queue.
    private var stalled: ChatStatus { ChatStatus(working: false, busy: true, needsYou: .init(reason: .stalled), recent: true) }
    private var looping: ChatStatus { ChatStatus(working: false, busy: true, needsYou: .init(reason: .looping), recent: true) }

    @Test func turnInFlightIsBusyEvenWhenNotWorking() {
        let s = HostSession(key: key, state: .idle).saying(stalled)
        #expect(!s.isWorkingNow && s.isTurnInFlight)
        let l = HostSession(key: key, state: .idle).saying(looping)
        #expect(!l.isWorkingNow && l.isTurnInFlight)
        #expect(HostSession(key: key, state: .working).saying(.workingNow).isTurnInFlight)
        #expect(!HostSession(key: key, state: .finished).saying(.quiet).isTurnInFlight)
        #expect(!HostSession(key: key, state: .working).isTurnInFlight)
    }

    @Test func sendOverlayKeepsAStalledTurnInFlight() {
        var work = OptimisticWork()
        work.begin(at: now)
        let t = now.addingTimeInterval(1)
        #expect(work.isTurnInFlight(HostSession(key: key, state: .finished).saying(.quiet), now: t))
        #expect(work.isTurnInFlight(HostSession(key: key, state: .idle).saying(stalled), now: t))
        #expect(!OptimisticWork().isTurnInFlight(HostSession(key: key, state: .finished).saying(.quiet), now: now))
        #expect(!OptimisticWork().isTurnInFlight(HostSession(key: key, state: .idle), now: now))
    }

    @Test func sendDecisionQueuesBehindAStalledTurn() {
        #expect(SendDecision.midTurn(inFlight: true, turnOpen: nil))
        #expect(SendDecision.midTurn(inFlight: false, turnOpen: true))
        #expect(!SendDecision.midTurn(inFlight: false, turnOpen: false))
        #expect(!SendDecision.midTurn(inFlight: false, turnOpen: nil))
        let s = HostSession(key: key, state: .idle).saying(stalled)
        #expect(SendDecision.midTurn(inFlight: s.isTurnInFlight, turnOpen: s.turnOpen))
    }
}
