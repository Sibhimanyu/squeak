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

    @Test func aDuckRowsHeadingIsTheDucksNameWhetherOpenOrClosedNeverItsChatTitle() {
        for isOpen in [true, false] {
            let f = feed(posts: [post(1, "hi", by: RoomAuthor(kind: .agent, id: "s1", name: "x"), at: base, sid: "s1")], threads: [thread("s1", name: "Marlow", isOpen: isOpen)])
            let duck = groups(RoomMessages.build(feed: f, now: now, calendar: cal)).first { $0.author.kind == .duck }
            #expect(duck?.author.name == "Marlow")
        }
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

    @Test func aHandoffNamesTheReceiverTheHostSent() throws {
        let json = #"{"seq":2,"id":"p2","author":{"kind":"agent","id":"s1","name":"x"},"sessionId":"s1","kind":"message","level":"agents","text":"hi","toSessionId":"s9","toName":"Moss","at":1}"#
        let p = try JSONDecoder().decode(RoomPost.self, from: Data(json.utf8))
        #expect(p.toName == "Moss")
        let f = feed(posts: [p], threads: [thread("s1", name: "Pip")])
        let lines = RoomMessages.build(feed: f, now: now, calendar: cal).compactMap { if case .system(let s) = $0 { s.text } else { nil } }
        #expect(lines.count == 1 && lines[0].hasPrefix("Pip to Moss"))
    }

    @Test func duckToDuckNotesShowAsAMentionedLineWithTheWholeMessageKept() {
        let agent = RoomAuthor(kind: .agent, id: "s1", name: "x")
        let f = feed(posts: [post(1, "Sage, the API changed.\nSee routes.ts for the new shape.", by: agent, at: base, kind: .message, level: .agents, sid: "s1", to: "s2")],
                     threads: [thread("s1", name: "Pip"), thread("s2", name: "Sage")])
        let lines = RoomMessages.build(feed: f, now: now, calendar: cal).compactMap { if case .system(let s) = $0 { s } else { nil } }
        let h = lines[0].handoff!
        #expect(h.senderName == "Pip" && h.mention == "@Sage")
        #expect(h.body == "Sage, the API changed.\nSee routes.ts for the new shape.")
        #expect(!RoomRowPlan.clip(h.body).clipped)
    }

    @Test func aDucksWorkingPlanAndNeedsPostsDrawAsPlainDuckMessages() {
        let agent = RoomAuthor(kind: .agent, id: "s1", name: "x")
        let took = RoomPost(seq: 1, id: "p1", author: agent, sessionId: "s1", kind: .working, text: "Redoing settings", at: base)
        let plan = RoomPost(seq: 2, id: "p2", author: agent, sessionId: "s1", kind: .plan, text: "Redo settings", detail: "1. Grid\n2. Tests", at: base + min)
        let blocked = RoomPost(seq: 3, id: "p3", author: agent, sessionId: "s1", kind: .needs, text: "Need an API key", at: base + 2 * min)
        let f = feed(posts: [took, plan, blocked], threads: [thread("s1", name: "Pip")])
        let items = RoomMessages.build(feed: f, now: now, calendar: cal)
        #expect(!items.contains { if case .system = $0 { true } else { false } }, "no status line")
        let m = groups(items).flatMap(\.messages)
        #expect(m.map(\.id) == ["p1", "p2", "p3"] && m.allSatisfy { $0.author.kind == .duck && $0.author.name == "Pip" })
        #expect(m[0].parts == [.text("Redoing settings", .normal)] && m[2].parts == [.text("Need an API key", .attention)])
    }

    @Test func postDetailAndCommentTargetDecode() throws {
        let json = #"{"seq":1,"id":"p1","author":{"kind":"agent","name":"x"},"kind":"plan","level":"room","text":"T","detail":"D","replyTo":"p0","at":5}"#
        let p = try JSONDecoder().decode(RoomPost.self, from: Data(json.utf8))
        #expect(p.kind == .plan && p.detail == "D" && p.replyTo == "p0")
    }

    @Test func aPostWithACardDrawsAsAPlainDuckMessage() throws {
        // An older host still sends `card` on a Duck's post: it decodes, and the row is the post's own words, not a card.
        let json = #"{"seq":1,"id":"p1","author":{"kind":"agent","name":"Claude"},"sessionId":"s1","kind":"message","level":"room","text":"Greenroom 1.11.0 is out","card":{"headline":"Greenroom 1.11.0 is out","status":"Done","points":["a"],"forYou":"Update."},"at":\#(base)}"#
        let p = try JSONDecoder().decode(RoomPost.self, from: Data(json.utf8))
        #expect(p.card != nil)
        let m = groups(RoomMessages.build(feed: feed(posts: [p], threads: [thread("s1", name: "Pip")]), now: now, calendar: cal)).flatMap(\.messages)
        #expect(m.count == 1 && m[0].author.kind == .duck && m[0].author.name == "Pip")
        #expect(m[0].parts == [.text("Greenroom 1.11.0 is out", .normal)])
    }

    @Test func aTracePostFromAnOlderHostIsNotDrawn() throws {
        let json = #"{"seq":1,"id":"fb:trace:s1:t9","author":{"kind":"agent","name":"Upma"},"sessionId":"s1","kind":"message","level":"room","text":"Upma changed the timer for Sibhi","onBehalf":true,"turnId":"s1:t9","at":\#(base)}"#
        let p = try JSONDecoder().decode(RoomPost.self, from: Data(json.utf8))
        #expect(p.isTrace)
        let items = RoomMessages.build(feed: feed(posts: [p], threads: [thread("s1", name: "Upma")]), now: now, calendar: cal)
        #expect(!items.contains { if case .group = $0 { true } else if case .system = $0 { true } else { false } })
    }

    @Test func aPageWithTurnsFromAnOlderHostDecodesAndDrawsNoRippleRows() throws {
        let json = #"{"posts":[],"latestSeq":0,"threads":[{"sessionId":"s1","title":"T","state":"idle"}],"turns":[{"id":"s1:1","sessionId":"s1","threadTitle":"T","startedAt":\#(base),"endedAt":\#(base + 60_000),"outcome":"finished","prompt":"fix it","author":{"name":"Sibhi","me":true},"outcomeText":"Fixed it."},{"bad":true}],"canPost":true}"#
        let page = try JSONDecoder().decode(RoomPage.self, from: Data(json.utf8))
        #expect(page.turns?.map(\.id) == ["s1:1"])
        var f = RoomFeed()
        f.apply(page: page)
        #expect(RoomMessages.build(feed: f, now: now, calendar: cal).isEmpty, "no prompt or reply rows from a turn")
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

    @Test func goShowsHandingOverThenTheJobSteppesAsideForTheDucksOwnTurn() {
        var f = feed(posts: [mePost], threads: [thread("s2", name: "Nibs")], jobs: [offerJob()])
        f.beginJob("job:1", action: .go(sessionId: "s2"), title: "Nibs")
        guard case .offer(let o) = groups(RoomMessages.build(feed: f, now: now, calendar: cal))[1].messages[0].parts[0] else { Issue.record("no offer"); return }
        #expect(o.note == "Handing over\u{2026}" && o.buttons.isEmpty)
        f.upsert(job: RoomTask(id: "job:1", messageId: "p1", text: "t", state: .working, handedTo: RoomTaskHandedTo(sessionId: "s2", title: "T-s2", turnId: "x"), createdAt: base + min, updatedAt: base + 2 * min))
        #expect(groups(RoomMessages.build(feed: f, now: now, calendar: cal)).count == 1)
        f.failJob("job:1", message: "Nope")
        f.upsert(job: offerJob(state: .waiting))  // a copy that lands ends the refusal
    }

    @Test func notNowDismissesInPlaceAndRefusalsShowUnderTheOffer() {
        var f = feed(posts: [mePost], threads: [thread("s2")], jobs: [offerJob()])
        f.failJob("job:1", message: "Already handed over.")
        guard case .offer(let o) = groups(RoomMessages.build(feed: f, now: now, calendar: cal))[1].messages[0].parts[0] else { Issue.record("no offer"); return }
        #expect(o.error == "Already handed over.")
        f.upsert(job: RoomTask(id: "job:1", messageId: "p1", text: "t", state: .dropped, createdAt: base + min, updatedAt: base + 3 * min))
        #expect(groups(RoomMessages.build(feed: f, now: now, calendar: cal)).count == 1)
    }

    @Test func noFittingDuckIsAQuietSystemLine() {
        let f = feed(posts: [mePost], jobs: [offerJob(noSuggestion: true)])
        let all = RoomMessages.build(feed: f, now: now, calendar: cal).compactMap { if case .system(let s) = $0 { s } else { nil } }
        #expect(all.filter { $0.task != nil }.count == 1)  // the Task itself, with its state
        let lines = all.filter { $0.task == nil }
        #expect(lines.count == 1 && lines[0].text == "No duck fits this task \u{2014}")
        #expect(lines[0].buttons.map(\.title) == ["Start a new duck", "Drop"])
        #expect(lines[0].buttons.map(\.action) == [.newThread, .drop])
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

    @Test func workingLinesAreOnePerWorkingDuckOldestFirst() {
        let f = feed(threads: [
            thread("s1", name: "Pip", state: .working, progress: RoomProgress(current: 3, total: 5), workingOn: "updating the layout builder", started: base + 5 * min),
            thread("s2", state: .working, started: base), thread("s3", state: .idle), thread("s4", state: .waiting),
        ])
        let w = RoomMessages.working(feed: f)
        #expect(w.map(\.sessionId) == ["s2", "s1"])
        #expect(w[1].name == "Pip" && w[1].detail == "updating the layout builder \u{00B7} 3 of 5")
        #expect(w[0].detail == nil && w[0].name == "T-s2")
    }

    @Test func headerShowsOnlyDucksOpen() {
        let closed = [PondDuck(id: "a", name: "A", isOpen: false, currentSessionId: "a"), PondDuck(id: "b", name: "B", isOpen: false, currentSessionId: "b")]
        #expect(RoomDucks.headerDucks(roster: closed, now: now).isEmpty)
        let mixed = closed + [PondDuck(id: "c", name: "C", currentSessionId: "c")]
        #expect(RoomDucks.headerDucks(roster: mixed, now: now).map(\.sessionId) == ["c"])
    }

    @Test func presenceText() {
        let hour = now.addingTimeInterval(-7200)
        let ms = Int64(hour.timeIntervalSince1970 * 1000)
        let ducks = [
            thread("off", name: "Juno", isOpen: false, lastActive: ms),
            thread("idle", name: "Nibs", role: "Control bar", lastActive: ms),
            thread("work", name: "Pip", state: .working, progress: RoomProgress(current: 3, total: 5), lastActive: ms + 3_600_000),
            thread("wait", name: "Marlow", state: .waiting, lastActive: ms + 1_800_000),
        ].map { RoomDucks.duck($0, now: now) }
        #expect(ducks.map(\.name) == ["Juno", "Nibs", "Pip", "Marlow"])
        #expect(ducks.map(\.presenceLine) == ["Closed 2h ago", "Idle \u{00B7} 2h ago", "Working \u{00B7} 3 of 5", "Waiting on you"])
        #expect(ducks.map(\.presence) == [.off, .idle, .working, .waiting])
        #expect(ducks[1].roleLine == "Control bar" && ducks[2].roleLine == "T-work" && !ducks[0].isOpen)
        #expect(Words.ago(RoomDucks.seconds(Int64(now.addingTimeInterval(-90_000).timeIntervalSince1970 * 1000), now: now)) == "yesterday")
        #expect(RoomDucks.agentLabel("claude") == "Claude" && RoomDucks.agentLabel("codex") == "Codex" && RoomDucks.agentLabel(nil) == nil)
    }

    @Test func headerWordsAndTabTooltip() {
        #expect(RoomDucks.subtitle(people: 2, ducks: 5) == "2 people \u{00B7} 5 ducks open")
        #expect(RoomDucks.subtitle(people: 1, ducks: 1) == "1 person \u{00B7} 1 duck open")
        #expect(RoomDucks.subtitle(people: 1, ducks: 0) == "1 person \u{00B7} no ducks open")
    }

    // MARK: Lenient decode, mentions, routes

    @Test func decodesDucksLenientlyAndOlderHostsRenderWithNameTitleAndOpen() throws {
        let json = """
        {"posts":[],"latestSeq":0,"threads":[
          {"sessionId":"a","title":"Fix feed","state":"idle"},
          {"sessionId":"b","title":"Old title","state":"working","name":"Pip","role":"Layout builder","open":false,"lastActiveAt":99,"future":1},
          {"sessionId":"c","title":"T","state":"idle","open":"sideways","name":""}],
         "turns":[{"id":"b:1","sessionId":"b","threadTitle":"T","startedAt":1,"ducklings":{"count":2,"done":1,"items":[{"label":"x","state":"done"},{"label":"y","state":"weird"},{"nope":1}]}},
                  {"id":"b:2","sessionId":"b","threadTitle":"T","startedAt":2,"ducklings":{"count":0}}],
         "tasks":[{"id":"job:1","messageId":"p","state":"waiting","suggestion":{"sessionId":"b","title":"Pip","pitch":"did it"}}]}
        """
        let page = try JSONDecoder().decode(RoomPage.self, from: Data(json.utf8))
        let t = page.threads
        #expect(t[0].duckName == "Fix feed" && t[0].isOpen && t[0].role == nil)
        #expect(t[1].duckName == "Pip" && !t[1].isOpen && t[1].role == "Layout builder" && t[1].lastActiveAt == 99)
        #expect(t[2].duckName == "T" && t[2].isOpen)
        let d = page.turns?[0].ducklings
        #expect(d?.count == 2 && d?.done == 1 && d?.items.map(\.state) == [.done, .running])
        #expect(page.turns?[1].ducklings == nil)
        #expect(page.tasks?[0].suggestion?.pitch == "did it")
    }

    @Test func aThreadFrameReplacesTheDuckInPlace() {
        var f = feed(threads: [thread("s1", name: "Pip"), thread("s2")])
        f.upsert(thread: thread("s1", name: "Pipette", isOpen: false, role: "Layout"))
        #expect(f.threads.map(\.duckName) == ["Pipette", "T-s2"] && f.threads[0].isOpen == false)
        f.upsert(thread: thread("s3"))
        #expect(f.threads.count == 3)
    }

    @Test func mentionsPickDucksByTheirNames() {
        #expect(RoomMention.active(in: "hello @pi")?.query == "pi")
        #expect(RoomMention.active(in: "mail a@b") == nil)
        let threads = [thread("a", name: "Pip", state: .working), thread("b", name: "Pia", isOpen: false), thread("c", name: "Nibs")]
        let c = RoomMention.candidates(query: "pi", threads: threads, people: ["Pia Nair"])
        // A Closed Duck keeps its name (08.4a): "b" is found as "Pia", after the open one, not by its chat title ("T-b").
        #expect(c.map(\.id) == ["t:a", "t:b", "p:Pia Nair"])
        #expect(c[1].insertion == "@Pia ")
        #expect(RoomMention.candidates(query: "t-b", threads: threads, people: []).isEmpty)
        #expect(c[0].addressee == .thread(sessionId: "a", title: "Pip") && c[0].insertion == nil)
        #expect(RoomMention.roomText("look", to: .person(name: "Priya")) == "@Priya look")
        #expect(RoomMention.roomText("are you done?", to: .thread(sessionId: "s1", title: "Pickle")) == "@Pickle are you done?")
        #expect(RoomMention.roomText("hello", to: .everyone) == "hello")
    }

    @Test func stateAndDuckBodiesAreStrict() {
        #expect(RoomDuckField.unchanged.json == nil && RoomDuckField.clear.json == .null && RoomDuckField.set("x").json == .string("x"))
    }

    // MARK: Flat rows: turn ids and the fallback mark

    @Test func aDuckPostCarriesItsTurnAndTheFallbackFlag() {
        var p = post(1, "Fixed the menus.", by: RoomAuthor(kind: .agent, id: "a", name: "Kit"), at: base + min, sid: "s1")
        p.turnId = "s1:t3"; p.fallback = true
        let f = feed(posts: [p], threads: [thread("s1", name: "Kit")])
        let m = groups(RoomMessages.build(feed: f, now: now, calendar: cal)).flatMap(\.messages)[0]
        #expect(m.turnId == "t3")
        #expect(RoomRowPlan.fallbackMark(for: m) == "written by Squeak")
    }

    @Test func aHostThatNamesNoTurnOpensTheChatItself() {
        let p = post(1, "Hello.", by: RoomAuthor(kind: .agent, id: "a", name: "Kit"), at: base + min, sid: "s1")
        let f = feed(posts: [p], threads: [thread("s1", name: "Kit")])
        let m = groups(RoomMessages.build(feed: f, now: now, calendar: cal)).flatMap(\.messages)[0]
        #expect(m.turnId == nil && !m.fallback)
        #expect(PondClick.target(message: m) == .duck("s1"))
    }

    @Test func oneSenderWithinFiveMinutesIsOneGroupAndSixMinutesStartsAnother() {
        let me = RoomAuthor(kind: .person, id: "owner", name: "Me")
        let f = feed(posts: [post(1, "a", by: me, at: base), post(2, "b", by: me, at: base + 4 * min), post(3, "c", by: me, at: base + 10 * min)])
        let g = groups(RoomMessages.build(feed: f, now: now, calendar: cal, owner: nil))
        #expect(g.map { $0.messages.count } == [2, 1])
    }
}
