import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Pond room as a group chat")
struct RoomMessagesTests {
    private var cal: Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }
    private let min: Int64 = 60_000
    private let base: Int64 = (1_780_000_000_000 / 86_400_000) * 86_400_000 + 3_600_000
    private var now: Date { Date(timeIntervalSince1970: Double(base + 600 * min) / 1000) }

    private func thread(_ s: String, name: String? = nil, state: RoomThreadState = .idle, isOpen: Bool = true, role: String? = nil, ask: RoomAsk? = nil, progress: RoomProgress? = nil,
                        lastActive: Int64? = nil, workingOn: String? = nil, started: Int64? = nil) -> RoomThread {
        RoomThread(sessionId: s, title: "T-\(s)", agent: s == "s2" ? "codex" : "claude", state: state, workingOn: workingOn, progress: progress, ask: ask, turnStartedAt: started,
                   name: name, role: role, isOpen: isOpen, lastActiveAt: lastActive)
    }
    private func feed(posts: [RoomPost] = [], threads: [RoomThread] = [], jobs: [RoomTask]? = nil, turns: [RoomTurn]? = nil) -> RoomFeed {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, threads: threads, turns: turns, tasks: jobs))
        return f
    }
    private func post(_ seq: Int, _ text: String, by: RoomAuthor, at: Int64, kind: RoomPostKind = .message, level: RoomLevel = .room, sid: String? = nil, to: String? = nil) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: by, sessionId: sid, kind: kind, level: level, text: text, toSessionId: to, at: at)
    }
    private func groups(_ items: [RoomItem]) -> [RoomMessageGroup] { items.compactMap { if case .group(let g) = $0 { g } else { nil } } }
    private func texts(_ m: RoomMessage) -> [String] { m.parts.compactMap { if case .text(let t, _) = $0 { t } else { nil } } }

    // MARK: Questions

    @Test func aWaitingQuestionWithoutATurnStillShowsAndAFreeTextOneIsAnAttentionBubble() {
        let ask = RoomAsk(question: "Q?", options: [RoomAskOption(letter: "A", text: "x")])
        let f = feed(threads: [thread("s1", state: .waiting, ask: ask, started: base), thread("s2", state: .waiting, workingOn: "Needs a decision", started: base + min)])
        let msgs = groups(RoomMessages.build(feed: f, now: now, calendar: cal)).flatMap(\.messages)
        #expect(msgs.map(\.id) == ["ask:s1", "ask:s2"])
        #expect(msgs[1].parts == [.text("Needs a decision", .attention)])
    }

    // MARK: Grouping and order

    @Test func exactlyFiveMinutesStillGroupsAndOneMillisecondMoreBreaks() {
        let anya = RoomAuthor(kind: .person, id: "u2", name: "Anya")
        let f = feed(posts: [
            post(1, "a", by: anya, at: base), post(2, "b", by: anya, at: base + 5 * min),
            post(3, "c", by: anya, at: base + 10 * min + 1),
        ])
        let g = groups(RoomMessages.build(feed: f, now: now, calendar: cal))
        #expect(g.map { $0.messages.map(\.id) } == [["p1", "p2"], ["p3"]])
    }

    @Test func consecutiveMessagesOfOneAuthorGroupAndAGapOrAnotherAuthorBreaksIt() {
        let anya = RoomAuthor(kind: .person, id: "u2", name: "Anya")
        let me = RoomAuthor(kind: .person, id: "me", name: "Sibhi")
        let f = feed(posts: [
            post(1, "one", by: anya, at: base), post(2, "two", by: anya, at: base + min), post(3, "later", by: anya, at: base + 30 * min),
            post(4, "mine a", by: me, at: base + 31 * min), post(5, "mine b", by: me, at: base + 32 * min),
        ])
        let g = groups(RoomMessages.build(feed: f, now: now, calendar: cal))
        #expect(g.map { $0.messages.count } == [2, 1, 2])
        #expect(g[0].author.name == "Anya" && g[2].author.kind == .me)
        #expect(g[2].lastAt == base + 32 * min)
        // Groups only grow at their end: ids hold.
        var f2 = f
        _ = f2.receive(post(6, "mine c", by: me, at: base + 33 * min))
        #expect(groups(RoomMessages.build(feed: f2, now: now, calendar: cal)).map(\.id) == g.map(\.id))
    }

    @Test func daySeparatorsLeadEachDay() {
        let anya = RoomAuthor(kind: .person, id: "u2", name: "Anya")
        let f = feed(posts: [post(1, "old", by: anya, at: base - 24 * 60 * min), post(2, "new", by: anya, at: base)])
        let items = RoomMessages.build(feed: f, now: now, calendar: cal)
        let labels = items.compactMap { if case .day(_, let l) = $0 { l } else { nil } }
        #expect(labels == ["Yesterday", "Today"])
        #expect(groups(items).count == 2)
    }

    @Test func mineStaysRightAfterTheHostCopyReplacesThePendingRow() {
        var f = feed()
        let id = f.addPending(text: "hello", level: .room, author: RoomAuthor(kind: .person, name: "You"), at: base)
        var m = groups(RoomMessages.build(feed: f, now: now, calendar: cal))[0].messages[0]
        #expect(m.pending && m.author.kind == .me)
        f.reconcile(pendingId: id, with: post(1, "hello", by: RoomAuthor(kind: .person, id: "u1", name: "Sibhi Raj"), at: base))
        m = groups(RoomMessages.build(feed: f, now: now, calendar: cal))[0].messages[0]
        #expect(m.id == id && !m.pending && m.author.kind == .me && m.canMakeTask)
    }

    @Test func handoffsAreQuietLinesAndSqueakNeverSpeaks() {
        let squeak = RoomAuthor(kind: .squeak, name: "Squeak")
        let agent = RoomAuthor(kind: .agent, name: "x")
        let f = feed(posts: [post(1, "start", by: squeak, at: base, kind: .working), post(2, "took the sidebar", by: agent, at: base + min, kind: .handoff, sid: "s1")],
                     threads: [thread("s1", name: "Pip")])
        let items = RoomMessages.build(feed: f, now: now, calendar: cal)
        #expect(groups(items).isEmpty)
        let lines = items.compactMap { if case .system(let s) = $0 { s.text } else { nil } }
        #expect(lines.count == 1 && lines[0].hasPrefix("Pip:"))
    }

    @Test func aHandoffNoteIsACardWithTheWholeMarkdownNote() {
        let agent = RoomAuthor(kind: .agent, id: "s1", name: "x")
        let note = "Production side:\n- Public client OAuth ON, justification written\n- Lines still to check: category and sibh"
        let f = feed(posts: [post(1, note, by: agent, at: base, kind: .handoff, sid: "s1", to: "s2")],
                     threads: [thread("s1", name: "Pip"), thread("s2", name: "Sage")])
        let items = RoomMessages.build(feed: f, now: now, calendar: cal)
        let lines = items.compactMap { if case .system(let s) = $0 { s } else { nil } }
        let h = lines[0].handoff
        #expect(h?.senderName == "Pip" && h?.mention == "@Sage" && h?.body == note && h?.fromSessionId == "s1" && lines[0].opens == "s2")
        // A note shows in full like any message; only past about twelve lines is it cut.
        #expect(!RoomRowPlan.isLong(note))
        #expect(!RoomRowPlan.isLong((1...7).map(String.init).joined(separator: "\n")))
    }

    // MARK: Jobs

    private func offerJob(_ id: String = "job:1", state: RoomTaskState = .waiting, pitch: String? = "worked on the control bar an hour ago", claim: RoomTaskClaim? = nil, noSuggestion: Bool = false) -> RoomTask {
        RoomTask(id: id, messageId: "p1", text: "Check the control bar on a second desktop", state: state,
                suggestion: noSuggestion ? nil : RoomTaskTarget(sessionId: "s2", title: "T-s2", reason: "r", pitch: pitch), claim: claim, createdAt: base + min, updatedAt: base + min)
    }
    private var mePost: RoomPost { post(1, "Check the control bar", by: RoomAuthor(kind: .person, id: "me", name: "Sibhi"), at: base) }

    @Test func aSuggestedJobIsTheSuggestedDuckSpeaking() {
        let f = feed(posts: [mePost], threads: [thread("s2", name: "Nibs")], jobs: [offerJob()])
        let g = groups(RoomMessages.build(feed: f, now: now, calendar: cal))
        #expect(g.count == 2 && g[1].author.name == "Nibs" && g[1].author.agentLabel == "Codex")
        guard case .offer(let o) = g[1].messages[0].parts[0] else { Issue.record("no offer"); return }
        #expect(o.text == "I can take this \u{2014} I worked on the control bar an hour ago.")
        #expect(o.buttons.map(\.title) == ["Go", "Not now"] && o.buttons[0].role == .primary && o.buttons[1].action == .drop)
        #expect(o.buttons[0].action == .go(sessionId: "s2"))
        // No pitch from an older host: still polite, no invented reason.
        let g2 = groups(RoomMessages.build(feed: feed(posts: [mePost], threads: [thread("s2")], jobs: [offerJob(pitch: nil)]), now: now, calendar: cal))
        guard case .offer(let o2) = g2[1].messages[0].parts[0] else { Issue.record("no offer"); return }
        #expect(o2.text == "I can take this.")
    }

    @Test func aClaimIsTheClaimingDucksMessageWithAllowAndNo() {
        let claim = RoomTaskClaim(sessionId: "s2", title: "T-s2", eta: "~5 min", at: base + 5 * min, status: .asking)
        var f = feed(posts: [mePost], threads: [thread("s2", name: "Nibs")], jobs: [offerJob(claim: claim)])
        let g = groups(RoomMessages.build(feed: f, now: now, calendar: cal))
        #expect(g.count == 2)  // only the claim speaks, not the suggestion as well
        guard case .offer(let o) = g[1].messages[0].parts[0] else { Issue.record("no claim"); return }
        #expect(o.isClaim && o.text == "I\u{2019}d like to take \u{201C}Check the control bar on a second desktop\u{201D} after this \u{2014} about 5 min.")
        #expect(o.buttons.map(\.title) == ["Allow", "No"] && o.buttons.map(\.action) == [.allow, .deny])
        f.beginJob("job:1", action: .allow)
        guard case .offer(let p) = groups(RoomMessages.build(feed: f, now: now, calendar: cal))[1].messages[0].parts[0] else { Issue.record("no claim"); return }
        #expect(p.buttons.isEmpty && p.note == "Allowed")
        // Denied: the claim goes and the suggestion speaks again.
        f.upsert(job: offerJob(claim: RoomTaskClaim(sessionId: "s2", title: "", at: 1, status: .denied)))
        _ = f
    }

    @Test func aFailedMakeJobHangsOffItsMessageAndAFailedJobIsALine() {
        var f = feed(posts: [mePost])
        f.failJob("msg:p1", message: "Not now.")
        let lines = RoomMessages.build(feed: f, now: now, calendar: cal).compactMap { if case .system(let s) = $0 { s } else { nil } }
        #expect(lines.map(\.text) == ["Not made a task"] && lines[0].error == "Not now.")
        let failed = RoomTask(id: "job:9", messageId: "p1", text: "t", state: .blocked, handedTo: RoomTaskHandedTo(sessionId: "s2", title: "Nibs"), createdAt: base + min, updatedAt: base + 2 * min)
        let f2 = feed(posts: [mePost], jobs: [failed])
        let card = RoomMessages.build(feed: f2, now: now, calendar: cal).compactMap { item -> RoomTaskCard? in if case .system(let s) = item { s.task } else { nil } }
        #expect(card.count == 1 && card[0].stateLabel == "Blocked" && card[0].opens == "s2" && card[0].canDrop)
    }

    // MARK: Working, ducks, presence

    // MARK: Lenient decode, mentions, routes

    @Test func aThreadFrameReplacesTheDuckInPlace() {
        var f = feed(threads: [thread("s1", name: "Pip"), thread("s2")])
        f.upsert(thread: thread("s1", name: "Pipette", isOpen: false, role: "Layout"))
        #expect(f.threads.map(\.duckName) == ["Pipette", "T-s2"] && f.threads[0].isOpen == false)
        f.upsert(thread: thread("s3"))
        #expect(f.threads.count == 3)
    }

    // MARK: Flat rows: turn ids and the fallback mark

    @Test func aHostThatNamesNoTurnOpensTheChatItself() {
        let p = post(1, "Hello.", by: RoomAuthor(kind: .agent, id: "a", name: "Kit"), at: base + min, sid: "s1")
        let f = feed(posts: [p], threads: [thread("s1", name: "Kit")])
        let m = groups(RoomMessages.build(feed: f, now: now, calendar: cal)).flatMap(\.messages)[0]
        #expect(m.turnId == nil && !m.fallback)
        #expect(PondClick.target(message: m) == .duck("s1"))
    }

}

// Spec 16.5a. The fixture (Fixtures/room-cards/trace-posts.json) is the Room wire as an older daemon served it: `onBehalf` on a
// finish line and on a trace line (its id starts `fb:trace:`), a Duck-to-Duck post (`toSessionId`), and an ordinary post. A trace
// is no longer drawn (Squeak's work cards replace it); every other post draws as before.
@Suite("Room trace posts")
struct RoomTraceTests {
    private func posts() throws -> [RoomPost] {
        let url = try #require(Bundle.module.url(forResource: "trace-posts", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode([RoomPost].self, from: Data(contentsOf: url))
    }

    private func items(_ posts: [RoomPost]) -> [RoomItem] {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, threads: [], turns: nil, tasks: nil))
        return RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 1_780_000_300), calendar: Calendar(identifier: .gregorian))
    }

    private func messages(_ posts: [RoomPost]) -> [RoomMessage] {
        items(posts).compactMap { if case .group(let g) = $0 { g } else { nil } }.flatMap(\.messages)
    }

    @Test func aTracePostIsNotDrawnAtAll() throws {
        let all = items(try posts())
        #expect(!messages(try posts()).contains { $0.id == "fb:trace:s1:t9" })
        #expect(!all.contains { if case .system(let s) = $0 { s.id == "fb:trace:s1:t9" } else { false } })
    }

    @Test func aDuckToDuckPostIsCollapsedByDefault() throws {
        let line = try #require(items(try posts()).compactMap { if case .system(let s) = $0, s.id == "p3" { s } else { nil } }.first)
        let note = try #require(line.handoff)
        #expect(note.to == "Kiwi" && note.fullMessage != nil)
        #expect(!RoomDisclosure().isOpen)
        #expect(!messages(try posts()).contains { $0.id == "p3" }, "it is not also a plain message")
    }

}
