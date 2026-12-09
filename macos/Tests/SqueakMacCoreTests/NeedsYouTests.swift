import Foundation
import Testing
@testable import SqueakMacCore

/// The owner's greenroom report (2026-11-26): the sidebar mark, the Pond Dashboard's tile, the Duck badge and the board each
/// counted a failed chat differently, and the red mark led nowhere. The daemon now decides what needs the person
/// (`chatStatus.needsYou`, `src/shared/chat-status.ts`); these tests decode the rows its own test wrote and check that every
/// surface below is a mapping of that one word.
@Suite("Needs you: the daemon's word and each surface's mapping")
struct NeedsYouTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    static let zoom = "Zoom SDK Video Subscription Instability"

    /// A hand-built row for layout tests: it carries the daemon's word for it (a failure not yet seen or a question needs the
    /// person, anything else does not), since the rule itself is the daemon's.
    private func chat(_ id: String, _ state: SessionState, title: String? = nil, ago: TimeInterval = 600, seen: Bool = false, why: String? = nil) -> HostSession {
        var s = HostSession(
            key: SessionKey(provider: "squeak", hostSessionId: id), title: title ?? id, repoName: "greenroom", branch: "main", cwd: "/w/greenroom",
            agent: "claude", state: state, lastActivityAt: now.addingTimeInterval(-ago), alive: true)
        if seen { s.errorSeenAt = now.addingTimeInterval(-60) }
        s.failureText = why
        switch state {
        case .blocked: s.chatStatus = .needs(.question)
        case .error: s.chatStatus = seen ? .quiet : .needs(.failed)
        case .working: s.chatStatus = .workingNow
        default: s.chatStatus = .quiet
        }
        return s
    }

    // MARK: the daemon's word

    @Test func namesEachReasonAndNothingElse() throws {
        #expect(try StatusFixture.session("awaiting-answer").needsYouReason == .answer)
        #expect(try StatusFixture.session("awaiting-approval").needsYouReason == .approval)
        #expect(try StatusFixture.session("awaiting-plan").needsYouReason == .plan)
        #expect(try StatusFixture.session("failed-unseen").needsYouReason == .failed)
        #expect(try StatusFixture.session("stalled").needsYouReason == .stalled)
        #expect(try StatusFixture.session("looping").needsYouReason == .looping)
        for quiet in ["working", "duckling-only-working", "idle-old"] { #expect(try StatusFixture.session(quiet).needsYouReason == nil) }
        #expect(NeedsYouReason.stalled.words == "Stopped responding")
    }

    @Test func aFailureStopsCountingWhenSeen() throws {
        #expect(try StatusFixture.session("failed-unseen").needsYouReason == .failed)
        let seen = try StatusFixture.session("failed-seen")
        #expect(seen.errorSeenAt != nil && seen.needsYouReason == nil && !NeedsYou.failureCounts(seen))
    }

    @Test func aRowTheHostHasNotRuledOnNeedsNobodyAndDrawsNothing() {
        // Unruled: not working, not needing you, no mark, no crash.
        let old = HostSession(key: SessionKey(provider: "squeak", hostSessionId: "o"), state: .blocked, lastActivityAt: now, alive: true)
        #expect(old.chatStatus == .unruled && old.needsYouReason == nil && !NeedsYou.failureCounts(old) && !old.isLoopingNow)
        #expect(ChatMark.of(old, unread: false) == nil)
        #expect(StatusRollup.counting([old.chatStatus]).state == .idle)
        #expect(ClaudeActivity.of(old) == .none && !SessionOrdering.isActive(old))
    }

    // MARK: sidebar mark, rollup, board

    @Test func theSidebarMarkAndItsRollupFollowTheDaemonsWord() throws {
        let fresh = try StatusFixture.session("failed-unseen")
        let seen = try StatusFixture.session("failed-seen")
        #expect(ChatMark.of(fresh, unread: false)?.kind == .failed)
        #expect(ChatMark.of(seen, unread: false) == nil)
        let rollup = StatusRollup.counting([fresh, seen, try StatusFixture.session("idle-old")].map(\.chatStatus))
        // The pond says "1 needs you" and draws the failed mark (nothing waits, so no triangle).
        #expect(rollup.state == .failed && rollup.needsYou == 1)
        #expect(rollup.label(for: "greenroom") == "greenroom, 1 failed")
        let mixed = StatusRollup.counting([fresh, try StatusFixture.session("awaiting-approval")].map(\.chatStatus))
        #expect(mixed.state == .waiting && mixed.needsYou == 2)
        let busy = StatusRollup.counting([try StatusFixture.session("working"), try StatusFixture.session("idle-old")].map(\.chatStatus))
        #expect(busy.state == .working && busy.working == 1)
    }

    // MARK: the sidebar mark's tooltip and click

    // MARK: the Pond Dashboard tile and the Ducks list

    private func duck(_ id: String, off: Bool = false, reason: String? = nil, failure: String? = nil, activity: PondDuckActivity = .idle) -> PondDuck {
        var d = PondDuck(id: "duck-\(id)", name: id.uppercased(), isOpen: !off, currentSessionId: id)
        // The host's Duck rollup: a reason is a failure or a wait; else only working shows.
        if let reason { d.chatStatus = StatusRollup(state: reason == "failed" ? .failed : .waiting, needsYou: 1) }
        else if activity == .working { d.chatStatus = StatusRollup(state: .working, working: 1) }
        d.needsYouReason = reason
        d.failure = failure
        return d
    }

    @Test func decodesTheHostsRosterFieldsAndRequiresItsRollup() throws {
        let sent = #"{"id":"d","name":"","open":false,"activity":"error","needsYou":true,"chatStatus":{"activity":"error","working":0,"needsYou":1},"needsYouReason":"failed","failure":"Boom"}"#
        let d = try JSONDecoder().decode(PondDuck.self, from: Data(sent.utf8))
        #expect(d.needsYou && d.needsYouReason == "failed" && d.failure == "Boom")
        // The host's `needsYou` word alone is not its status: the Duck's own `chatStatus` is, and it is required.
        let quiet = try JSONDecoder().decode(PondDuck.self, from: Data(#"{"id":"d","name":"x","open":true,"activity":"idle","needsYou":true,"chatStatus":{"activity":"idle"}}"#.utf8))
        #expect(!quiet.needsYou && quiet.needsYouReason == nil)
        #expect(throws: DecodingError.self) { try JSONDecoder().decode(PondDuck.self, from: Data(#"{"id":"d","name":"x","open":true,"activity":"needsYou","needsYou":true}"#.utf8)) }
    }

    // MARK: the Duck badge

    // MARK: the host's words reach the Mac

}
