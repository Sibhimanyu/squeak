import Foundation
import Testing

@testable import SqueakMacCore

// Phase B2 "measure first": the headless benchmarks behind the felt-latency intervals (`PerfSignpost`). Generated data only
// (no live host, no database), the real Core types, one `perf <name> median=<ms> budget=<ms>` line each. Budgets: `Perf`.
// On demand only: the suite is skipped unless SQUEAK_BENCH is set, so the normal run never times anything.
// Run alone: `SQUEAK_BENCH=1 swift test --filter PerfBenchmarkTests` (add `-c release -Xswiftc -enable-testing` for release numbers).

// MARK: Generated chat

/// A chat of `events` events: turns of a prompt, `toolsPerTurn` tools (each added running, then updated done), a reply and an end.
private func generatedChat(events target: Int, toolsPerTurn: Int = 8) -> [TimelineEvent] {
    var out: [TimelineEvent] = []
    var seq = 0
    var turn = 0
    func next() -> Int { seq += 1; return seq }
    while out.count < target {
        turn += 1
        let t = "t\(turn)"
        out.append(Log.start(next(), t, "Please change the footer copy, turn \(turn), and run the tests when it is done."))
        for k in 0..<toolsPerTurn {
            let id = "\(t)-tool\(k)"
            let detail: [String: NativeJSON] = ["command": .string("swift test --filter Suite\(k)"), "output": .string(String(repeating: "line of output\n", count: 6))]
            out.append(Log.step(next(), t, id, .tool, "Run swift test \(k)", .running, detail: detail))
            out.append(Log.step(next(), t, id, .tool, "Run swift test \(k)", .done, detail: detail))
        }
        out.append(Log.reply(next(), t, "m-\(t)", "Done. The footer now reads the new copy and the tests pass.\n\n- changed Footer.swift\n- updated FooterTests.swift"))
        out.append(Log.end(next(), t, .done, reply: "m-\(t)"))
    }
    return Array(out.prefix(target))
}

// MARK: Generated Room

private func generatedPage(posts: Int, cards: Int) -> RoomPage {
    let ducks = ["Pip", "Upma", "Dosa", "Idli", "Vada"]
    let people = [RoomAuthor(kind: .person, id: "owner", name: "Sibhi"), RoomAuthor(kind: .person, id: "m2", name: "Aarav")]
    var list: [RoomPost] = []
    for i in 1...posts {
        let isDuck = i % 3 == 0
        let author = isDuck ? RoomAuthor(kind: .agent, id: "d-\(ducks[i % ducks.count])", name: ducks[i % ducks.count]) : people[i % 2]
        list.append(RoomPost(
            seq: i, id: "p\(i)", author: author, sessionId: isDuck ? "s-\(ducks[i % ducks.count])" : nil, kind: .message, level: .room,
            text: "Message number \(i): can someone take a look at the failing footer test and the spacing on the settings page?",
            at: 1_800_000_000_000 + Int64(i) * 60_000))
    }
    var tasks: [RoomTask] = []
    for c in 0..<cards {
        let duck = ducks[c % ducks.count]
        let post = "p\(1 + (c * posts) / max(cards, 1))"
        let done = c % 4 != 0
        let card = WorkCard(
            id: "job:\(c)", postId: post, title: "Fix the footer, part \(c)", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
            duck: WorkDuck(duckId: "d-\(duck)", name: duck, sessionId: "s-\(duck)\(c)"), status: done ? .done : .working, stepCount: 4 + c % 9,
            currentStep: done ? nil : "Running swift test", startedAt: 1_800_000_000_000 + Int64(c) * 300_000,
            endedAt: done ? 1_800_000_000_000 + Int64(c) * 300_000 + 120_000 : nil, outcome: done ? "Changed the footer copy" : nil, version: 3)
        tasks.append(RoomTask(
            id: card.id, messageId: card.postId, text: card.title, state: done ? .done : .working, createdAt: card.startedAt,
            updatedAt: card.startedAt + 3, card: card))
    }
    return RoomPage(posts: list, latestSeq: posts, tasks: tasks, postThreads: true)
}

// MARK: Generated Ponds

private func generatedSessions(ponds: Int, chats: Int) -> [HostSession] {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    return (0..<chats).map { i in
        let pond = i % ponds
        let ws = (i / ponds) % 4
        return HostSession(
            key: SessionKey(provider: "squeak", hostSessionId: "chat-\(i)"), title: "Chat \(i): fix the footer", repoName: "pond-\(pond)",
            branch: "stream-\(ws)", cwd: "/p/pond-\(pond)/ws-\(ws)", agent: "claude", state: i % 7 == 0 ? .working : (i % 11 == 0 ? .blocked : .finished),
            lastActivityAt: now.addingTimeInterval(-Double(i) * 600), alive: i % 5 != 0
        ).asTheDaemonWouldSay()
    }
}

private func generatedDirectory(ponds: Int) -> PondDirectory {
    PondDirectory(ponds: (0..<ponds).map { PondDirectory.Pond(id: "pond-\($0)", name: "pond-\($0)", projectId: "pond-\($0)", folder: "/p/pond-\($0)") })
}

private func generatedDucks(_ n: Int) -> [PondDuck] {
    let json = (0..<n).map { i in
        #"{"id":"d\#(i)","name":"Duck \#(i)","open":\#(i % 3 != 0),"currentSessionId":"s\#(i)","state":"idle","chatStatus":null,"lastActiveAt":\#(1_800_000_000_000 + i * 1000),"title":"Chat \#(i)"}"#
    }.joined(separator: ",")
    return (try? JSONDecoder().decode([PondDuck].self, from: Data("[\(json)]".utf8))) ?? []
}

// MARK: The benchmarks

@Suite("Perf harness", .serialized, .enabled(if: ProcessInfo.processInfo.environment["SQUEAK_BENCH"] != nil))
struct PerfBenchmarkTests {
    @Test func generatedChatIsTwoThousandEvents() {
        let events = generatedChat(events: 2000)
        #expect(events.count == 2000)
        var t = TurnTimeline()
        t.load(events, hasEarlier: false)
        #expect(t.turns.count > 100)
    }

    /// The host's whole log read at once (opening a long chat): `load`.
    @Test func timelineLoad2000() {
        let events = generatedChat(events: 2000)
        Perf.measure("timeline.load2000", budget: .init(debug: 25, release: 1)) {
            var t = TurnTimeline()
            t.load(events, hasEarlier: false)
        }
    }

    /// The same events one at a time, as the stream delivers them (the reduce every live event pays).
    @Test func timelineApplyEach2000() {
        let events = generatedChat(events: 2000)
        var applied = 0
        Perf.measure("timeline.applyEach2000", budget: .init(debug: 25, release: 1)) {
            var t = TurnTimeline()
            t.load([], hasEarlier: false)   // a baseline first: without one every event is only held
            for e in events { t.apply(e) }
            applied = t.turns.count
        }
        #expect(applied > 100, "the events must reduce into turns, not wait behind a missing baseline")
    }

    /// Everything the screens make from a loaded 2,000-event chat: presentation, the feed, the rows and what they derive.
    @Test func timelinePaintPlan2000() {
        let events = generatedChat(events: 2000)
        var loaded = TurnTimeline()
        loaded.load(events, hasEarlier: false)
        Perf.measure("timeline.paintPlan2000", budget: .init(debug: 7, release: 1.5)) {
            let presentation = TimelinePresentation(loaded, now: Date())
            let feed = ChatFeed(loaded)
            let cache = ChatRowsCache(), derived = RowDerivedCache()
            let rows = cache.rows(messages: presentation.messages, state: .finished)
            _ = derived.derived(rows: rows, generation: cache.generation)
            _ = feed.turns.count
        }
    }

    /// Open a long chat: load the log, then every step the first paint reads (`TimelineSteps.segments` per turn is in the presentation).
    @Test func chatOpenLoadAndPaint2000() {
        let events = generatedChat(events: 2000)
        Perf.measure("chat.open2000", budget: .init(debug: 30, release: 1.7)) {
            var t = TurnTimeline()
            t.load(events, hasEarlier: false)
            let presentation = TimelinePresentation(t, now: Date())
            _ = ChatFeed(t, pending: NativePendingStack())
            let cache = ChatRowsCache()
            _ = cache.rows(messages: presentation.messages, state: .finished)
        }
    }

    /// An appended event on a loaded long chat: the reduce, presentation and the diff the view compares.
    @Test func timelineAppendOneOn2000() {
        let events = generatedChat(events: 2000)
        let tail = events.suffix(1)
        var base = TurnTimeline()
        base.load(Array(events.dropLast()), hasEarlier: false)
        Perf.measure("timeline.appendOne2000", budget: .init(debug: 10, release: 1.6)) {
            var t = base
            let prev = TimelinePresentation(t, now: Date())
            for e in tail { _ = t.apply(e) }
            let cur = TimelinePresentation(t, now: Date())
            _ = cur.changedRows(from: prev)
        }
    }

    /// The Room's first page applied: 500 posts and 100 cards.
    @Test func roomFeedApply500and100() {
        let page = generatedPage(posts: 500, cards: 100)
        Perf.measure("room.feedApply500+100", budget: .init(debug: 130, release: 1)) {
            var feed = RoomFeed()
            feed.apply(page: page, pageSize: nil)
        }
    }

    /// One post arriving into a held 500-post feed.
    @Test func roomFeedReceiveOneInto500() {
        let page = generatedPage(posts: 500, cards: 100)
        var held = RoomFeed()
        held.apply(page: page, pageSize: nil)
        let post = RoomPost(seq: 501, id: "p501", author: RoomAuthor(kind: .person, id: "owner", name: "Sibhi"), text: "one more", at: 1_900_000_000_000)
        Perf.measure("room.feedReceiveOne", budget: .init(debug: 1, release: 1)) {
            var f = held
            _ = f.receive(post)
        }
    }

    /// What the Room's view body builds on each feed change: the folded items, the unread divider, the work fold.
    @Test func roomItemsBuild500and100() {
        var feed = RoomFeed()
        feed.apply(page: generatedPage(posts: 500, cards: 100), pageSize: nil)
        let stamp = RoomItemsCache.Stamp(
            feedRevision: 1, owner: "Sibhi", memberView: false, selfId: nil, canMakeMemberTask: false, mentionNames: ["Sibhi"], bucket: 1)
        Perf.measure("room.itemsBuild500+100", budget: .init(debug: 80, release: 5)) {
            let items = RoomItemsCache().items(stamp, feed: feed, filesFor: { _ in nil })
            let divided = RoomUnread.insert(into: items, after: 250, count: 250)
            let folded = RoomWorkFold.apply(to: divided, seenAt: nil)
            _ = folded.count
        }
    }

    /// The sidebar: 200 chats across 30 Ponds into the tree, the pond sections, the Dashboard board.
    @Test func sidebarBuild30Ponds200Chats() {
        let sessions = generatedSessions(ponds: 30, chats: 200)
        let directory = generatedDirectory(ponds: 30)
        let now = Date(timeIntervalSince1970: 1_800_000_100)
        var sections: SidebarSections?
        Perf.measure("sidebar.build30x200", budget: .init(debug: 30, release: 2.5)) {
            let tree = SidebarTreeBuilder.build(sessions, now: now, includeEarlier: true, isUnread: { $0.key.hostSessionId.hasSuffix("3") })
            let split = SidebarSections.split(tree, directory: directory)
            _ = DashboardBoard.build(tree, now: now)
            sections = split
        }
        #expect((sections?.workspacesByPond.count ?? 0) > 20, "the generated chats should land in their Ponds")
    }

    /// The Pond roster: 60 Ducks sorted and worded.
    @Test func rosterBuild60Ducks() {
        let ducks = generatedDucks(60)
        #expect(ducks.count == 60)
        Perf.measure("roster.build60", budget: .init(debug: 2, release: 1)) {
            _ = RoomRoster.roster(ducks, threads: [])
        }
    }
}
