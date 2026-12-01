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

    @Test func aRowFromAnOlderDaemonNeedsNobodyAndDrawsNothing() {
        // No `chatStatus`: not working, not needing you, no mark, no crash.
        let old = HostSession(key: SessionKey(provider: "squeak", hostSessionId: "o"), state: .blocked, lastActivityAt: now, alive: true)
        #expect(old.chatStatus == nil && old.needsYouReason == nil && !NeedsYou.failureCounts(old) && !old.isLoopingNow)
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
        #expect(PondRowMark.of(rollup, count: 4) == .error)
        let busy = StatusRollup.counting([try StatusFixture.session("working"), try StatusFixture.session("idle-old")].map(\.chatStatus))
        #expect(busy.state == .working && busy.working == 1)
    }

    @Test func theBoardPutsAnUnseenFailureUnderNeedsYouAndReleasesASeenOne() throws {
        let fresh = try StatusFixture.session("failed-unseen")
        let at = fresh.lastActivityAt ?? now
        func lane(_ s: HostSession) -> DashboardLane {
            DashboardBoard.lane(for: SidebarTreeBuilder.build([s], now: at, includeEarlier: true).projects[0].workspaces[0], now: at)
        }
        #expect(lane(fresh) == .needsYou)
        #expect(lane(try StatusFixture.session("failed-seen")) != .needsYou)
    }

    // MARK: the sidebar mark's tooltip and click

    @Test func theMarkSaysWhichChatFailedAndWhereAClickGoes() {
        let failed = chat("z", .error, title: Self.zoom, why: "Squeak couldn't load this chat's earlier conversation.")
        let items = PondNeedsYou.items([chat("ok", .finished), failed, chat("seen", .error, seen: true)], title: { $0.title })
        #expect(items.map(\.key.hostSessionId) == ["z"])
        #expect(PondNeedsYou.help(items) == "1 chat failed: \(Self.zoom)")
        #expect(items[0].sentence == "Failed: Squeak couldn't load this chat's earlier conversation.")
        #expect(PondNeedsYou.target(items) == .chat(failed.key))

        let several = PondNeedsYou.items(
            [chat("a", .error, ago: 30), chat("b", .error, ago: 20), chat("c", .blocked, ago: 10), chat("d", .error, ago: 5)], title: { $0.title })
        #expect(several.map(\.title) == ["d", "c", "b", "a"], "newest first")
        #expect(PondNeedsYou.target(several) == .list)
        #expect(PondNeedsYou.help(several) == "4 chats need you: d, c, b and 1 more")
        #expect(PondNeedsYou.help(Array(several.filter { $0.reason == .failed })) == "3 chats failed: d, b, a")
        #expect(PondNeedsYou.target([]) == .nothing && PondNeedsYou.help([]) == "")
    }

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

    @Test func theTileAndTheListCountTheFailedClosedDuckThatTheOldTileMissed() {
        // greenroom: Pickle open and idle, the Zoom chat's Duck closed with an unseen failure.
        let ducks = [duck("pickle"), duck("zoom", off: true, reason: "failed", failure: "Couldn't load", activity: .error)]
        let sessions = [chat("pickle", .idle), chat("zoom", .error, title: Self.zoom)]
        let l = PondHomeLayout.buildRoster(ducks: ducks, sessions: sessions, detail: nil, me: "Me", hostIdFor: { $0.key.hostSessionId })
        #expect(l.count(in: .needsYou) == 1)
        let row = l.threads.first { $0.duckId == "duck-zoom" }!
        #expect(row.failed && row.failureText == "Couldn't load" && row.needsYou)
        #expect(PondDashboardScope.needsYou.includes(row))
        #expect(!PondDashboardScope.needsYou.includes(l.threads.first { $0.duckId == "duck-pickle" }!))
        // The host's counts agree: the same rule, open or closed.
        let counts = PondCounts(open: 1, working: 0, needsYou: 1, closed: 1, total: 2)
        #expect(counts.count(.needsYou) == 1)
    }

    @Test func aSeenFailureLeavesTheListAndCarriesNoRedMark() {
        let l = PondHomeLayout.buildRoster(
            ducks: [duck("zoom", off: true)], sessions: [chat("zoom", .error, seen: true)], detail: nil, me: "Me", hostIdFor: { $0.key.hostSessionId })
        #expect(l.count(in: .needsYou) == 0 && !l.threads[0].failed && l.threads[0].state == .finished)
        // On this Mac's own build path the row's state follows the rule too.
        #expect(PondThreadState(chat("x", .error, seen: true)) == .finished)
        #expect(PondThreadState(chat("x", .error)) == .failed)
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

    @Test func aDucksFailureBadgeSaysWhyAndASeenOneIsGone() {
        let failed = duck("pickle", reason: "failed", failure: "Couldn't load", activity: .error)
        let model = DuckAvatarRow.build(roster: RoomRoster.roster([failed, duck("moss")]), place: .dashboard)
        let a = model.ducks.first { $0.id == "duck-pickle" }!
        #expect(a.failed && a.needsYou && a.opensChat)
        #expect(a.needsYouWords == "Failed: Couldn't load")
        let b = model.ducks.first { $0.id == "duck-moss" }!
        #expect(!b.failed && !b.needsYou && b.needsYouWords == nil)
        // Waiting keeps the triangle: needs you, but not failed.
        var waiting = duck("w", reason: "question", activity: .needsYou)
        waiting.statusLine = "Needs you"
        let w = DuckAvatarRow.build(roster: RoomRoster.roster([waiting]), place: .dashboard).ducks[0]
        #expect(w.needsYou && !w.failed && w.needsYouWords == "Waiting on you")
    }

    // MARK: the host's words reach the Mac

    @Test func theHostsSeenTimeAndFailureWordsReachTheChat() throws {
        let json = #"{"id":"6afc","status":"error","errorSeenAt":"2026-11-26T03:00:00.000Z","needsYou":{"reason":"failed","text":"Couldn't load"}}"#
        let s = try JSONDecoder().decode(NativeSession.self, from: Data(json.utf8))
        #expect(s.errorSeenAt != nil && s.failureText == "Couldn't load")
        let h = NativeAdapter.map(s, overlay: nil, workspaceName: nil, workspaceTitle: nil)
        #expect(h.errorSeenAt != nil && h.failureText == "Couldn't load" && h.state == .error)
        #expect(h.needsYouReason == nil, "an older daemon says nothing: no reason")
        let plain = try JSONDecoder().decode(NativeSession.self, from: Data(#"{"id":"b","status":"error"}"#.utf8))
        #expect(plain.errorSeenAt == nil && plain.failureText == nil)
    }
}
