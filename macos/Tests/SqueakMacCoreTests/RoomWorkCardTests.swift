import Foundation
import Testing

@testable import SqueakMacCore

// Room v3 lane D: the work card model, its presentation, where it sits in the feed (racing with its post), the fold, the
// composer's recipient chip, the away digest and the new task actions' wire shape.

private func fixtureTasks() throws -> [RoomTask] {
    let url = try #require(Bundle.module.url(forResource: "work-cards", withExtension: "json", subdirectory: "room-v3"))
    return try JSONDecoder().decode([Failable<RoomTask>].self, from: Data(contentsOf: url)).compactMap(\.value)
}

private func fixtureCard(_ id: String) throws -> WorkCard {
    try #require(try fixtureTasks().first { $0.id == id }?.card)
}

private let utc: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()
private func card(
    _ id: String = "t1", post: String = "p1", status: WorkCardStatus = .working, moment: WorkMoment? = nil, outcome: String? = nil, version: Int = 1,
    started: Int64 = 1_000_000, ended: Int64? = nil, decisions: [WorkDecision] = [], step: String? = "Running swift test", duck: String = "Pip"
) -> WorkCard {
    WorkCard(
        id: id, postId: post, title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-\(duck)", name: duck, sessionId: "s-\(duck)"), status: status, stepCount: 3, currentStep: step,
        startedAt: started, endedAt: ended, moment: moment, decisions: decisions, outcome: outcome, version: version)
}

private func task(_ c: WorkCard, createdAt: Int64 = 1_000_000) -> RoomTask {
    RoomTask(id: c.id, messageId: c.postId, text: c.title, state: .working, createdAt: createdAt, updatedAt: createdAt + Int64(c.version), card: c)
}

private func person(_ seq: Int, _ text: String, at: Int64) -> RoomPost {
    RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, id: "owner", name: "Sibhi"), kind: .message, level: .room, text: text, at: at)
}

private func question(options: [String] = ["Merge now", "Wait"], answered: WorkDecision? = nil) -> WorkMoment {
    .question(requestId: "r1", text: "Merge now or wait?", options: options, freeText: true, answered: answered)
}

private func by(_ name: String = "Asha") -> WorkDecision.By { .init(id: name.lowercased(), name: name) }

@Suite("Work card: decode")
struct WorkCardDecodeTests {
    @Test func fixtureDecodesAllSeven() throws {
        let tasks = try fixtureTasks()
        #expect(tasks.count == 8)
        let cards = tasks.compactMap(\.card)
        #expect(cards.count == 8)
        #expect(cards.map(\.status) == [.working, .waiting, .asking, .asking, .done, .done, .failed, .asking])
        let working = try fixtureCard("working")
        #expect(working.currentStep == "Running swift test")
        #expect(working.files == [WorkFile(path: "Footer.swift", edited: true)])
        #expect(working.askedBy.name == "Sibhi" && working.duck.name == "Pip" && working.version == 1)
        #expect(working.postId == "post-working")
    }

}

@Suite("Work card: presentation")
struct WorkCardPresentationTests {
    @Test func questionButtonsAnswerAndFreeze() {
        let c = card(status: .asking, moment: question())
        guard case .question(let idle)? = WorkCardPresentation(c).sections.first else { return }
        #expect(idle.options.allSatisfy { $0.state == .idle })
        #expect(idle.options[1].kind == .act(.answer(requestId: "r1", choice: "Wait", text: nil)))
        // Pressed: that button is in flight, the others and the words field wait.
        let local = RoomTaskLocal(pending: .answer(requestId: "r1", choice: "Wait", text: nil))
        guard case .question(let busy)? = WorkCardPresentation(c, local: local).sections.first else { return }
        #expect(busy.options.map(\.state) == [.disabled, .inFlight])
        #expect(busy.freeTextState == .inFlight)
        #expect(!busy.options[0].isEnabled)
        // A refusal shows inline and frees the buttons again.
        let failed = RoomTaskLocal(error: "That did not go through.")
        let p = WorkCardPresentation(c, local: failed)
        #expect(p.error == "That did not go through.")
        guard case .question(let again)? = p.sections.first else { return }
        #expect(again.options.allSatisfy { $0.state == .idle })
    }

    @Test func approvalButtons() {
        let c = card(status: .asking, moment: .approval(requestId: "r2", text: "Run a command", command: "xcrun notarytool", answered: nil))
        guard case .approval(let a)? = WorkCardPresentation(c).sections.first else { Issue.record("approval"); return }
        #expect(a.needLine == "Pip wants to run a command" && a.command == "xcrun notarytool")
        #expect(a.buttons.map(\.title) == ["Allow once", "Deny"])
        #expect(a.buttons[0].kind == .act(.allowRequest(requestId: "r2")) && a.buttons[0].role == .primary)
        #expect(a.buttons[1].kind == .act(.denyRequest(requestId: "r2")) && a.buttons[1].role == .deny)
        let busy = WorkCardPresentation(c, local: RoomTaskLocal(pending: .allowRequest(requestId: "r2")))
        guard case .approval(let b)? = busy.sections.first else { return }
        #expect(b.buttons.map(\.state) == [.inFlight, .disabled])
    }

}

@Suite("Work card: in the feed")
struct WorkCardFeedTests {
    private func feed(posts: [RoomPost] = [], jobs: [RoomTask] = []) -> RoomFeed {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, threads: [], turns: [], tasks: jobs))
        return f
    }
    private func items(_ f: RoomFeed) -> [RoomItem] { RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 2_000), calendar: utc, owner: "Sibhi") }
    private func ids(_ f: RoomFeed) -> [String] { items(f).filter { if case .day = $0 { false } else { true } }.map(\.id) }

    @Test func cardTakesItsPostsPlaceAndSuppressesTheRow() {
        let f = feed(posts: [person(1, "hello", at: 1_000_000), person(2, "@Pip fix the footer", at: 1_100_000), person(3, "thanks", at: 1_200_000)], jobs: [task(card(post: "p2", started: 1_100_000))])
        let rows = ids(f)
        #expect(rows.contains("w:t1"))
        #expect(rows.firstIndex(of: "w:t1")! > rows.firstIndex(where: { $0.hasPrefix("g:") })!)
        // The post's own text is not drawn as a message.
        let texts = items(f).flatMap { item -> [String] in
            guard case .group(let g) = item else { return [] }
            return g.messages.flatMap { m in m.parts.compactMap { if case .text(let t, _) = $0 { t } else { nil } } }
        }
        #expect(!texts.contains("@Pip fix the footer") && texts.contains("hello") && texts.contains("thanks"))
        // Placed between the two posts around it.
        let all = items(f)
        let i = all.firstIndex { $0.id == "w:t1" }!
        if case .group(let before) = all[i - 1], case .group(let after) = all[i + 1] {
            #expect(before.messages.last?.id == "p1" && after.messages.first?.id == "p3")
        } else { Issue.record("expected messages either side") }
    }

    @Test func duplicateAndOutOfOrderVersionsKeepTheNewest() throws {
        var f = feed(jobs: [task(card(version: 5, step: "five"))])
        f.upsert(job: task(card(version: 5, step: "dup")))
        #expect(f.jobs.first?.card?.currentStep == "five")
        f.upsert(job: task(card(version: 3, step: "three")))
        #expect(f.jobs.first?.card?.currentStep == "five" && f.jobs.first?.card?.version == 5)
        f.upsert(job: task(card(version: 6, step: "six")))
        #expect(f.jobs.first?.card?.currentStep == "six")
        // An older event arriving after a newer one still loses, even with a later updatedAt.
        var late = task(card(version: 4, step: "four")); late.updatedAt = 99_999_999
        f.upsert(job: late)
        #expect(f.jobs.first?.card?.version == 6)
    }

    @Test func pressInFlightShowsOnTheRowAndEndsWithTheAnswer() {
        var f = feed(jobs: [task(card(status: .asking, moment: question()))])
        f.beginJob("t1", action: .answer(requestId: "r1", choice: "Wait", text: nil))
        guard case .work(let w)? = items(f).first(where: { $0.id == "w:t1" }) else { Issue.record("row"); return }
        #expect(w.local?.pending == .answer(requestId: "r1", choice: "Wait", text: nil))
        f.upsert(job: task(card(status: .working, version: 2, decisions: [WorkDecision(kind: .answer, choice: "Wait", by: by(), at: 1)])))
        guard case .work(let after)? = items(f).first(where: { $0.id == "w:t1" }) else { return }
        #expect(after.local == nil)
    }
}

@Suite("Work card: fold")
struct WorkCardFoldTests {
    private func row(_ c: WorkCard) -> RoomItem { .work(RoomWorkRow(card: c, at: 1)) }
    private func folded(_ items: [RoomItem]) -> [String: Bool] {
        Dictionary(uniqueKeysWithValues: items.compactMap { if case .work(let w) = $0 { (w.card.id, w.folded) } else { nil } })
    }
    private func landed(_ id: String, ended: Int64) -> WorkCard {
        card(id, status: .done, moment: .result(pr: .init(number: 1, url: "", state: .merged), diffstat: nil, tests: nil, release: nil, summary: nil, shipped: nil),
             outcome: "PR #1 merged", started: 1, ended: ended)
    }

    @Test func settledCardsFoldExceptTheNewestUnread() {
        let items = [row(landed("old", ended: 100)), row(landed("mid", ended: 200)), row(landed("new", ended: 300)), row(card("live"))]
        // Seen up to 150: "mid" and "new" are unread; the newest of them stays open, the rest fold.
        #expect(RoomWorkFold.apply(to: items, seenAt: 150).isEmpty == false)
        #expect(folded(RoomWorkFold.apply(to: items, seenAt: 150)) == ["old": true, "mid": true, "new": false, "live": false])
        // Everything seen: all settled cards fold.
        #expect(folded(RoomWorkFold.apply(to: items, seenAt: 1000)) == ["old": true, "mid": true, "new": true, "live": false])
        // Never opened: everything is unread, the newest settled still stands open.
        #expect(folded(RoomWorkFold.apply(to: items, seenAt: nil)) == ["old": true, "mid": true, "new": false, "live": false])
    }

}

@Suite("Recipient chip")
struct RecipientChipTests {
    private let ducks = ["Pip", "Bean", "Ruby 2"]

}

@Suite("Away digest")
struct AwayDigestTests {
    private let json = """
    {"since": 1700000000000, "items": [
      {"id":"a1","kind":"needs-you","text":"Pip needs your OK to run a command","cardId":"t1","sessionId":"s1"},
      {"id":"a2","kind":"landed","text":"Bean landed PR #214","cardId":"t2"},
      {"id":"a3","kind":"failed","text":"Pip failed"},
      {"id":"a4","kind":"messages","text":"Asha and Dev posted 3 messages","postId":"p9"},
      {"id":"a5","kind":"sparkle","text":"something new"},
      {"nope": true}
    ]}
    """

}

@Suite("Work card actions")
struct WorkCardActionTests {
    private func obj(_ a: RoomTaskAction) -> [String: NativeJSON] {
        guard case .object(let o) = a.body else { return [:] }
        return o
    }

}

// The Room cards of the approved mock (ushuaia/.context/mocks/room-cards): what a card draws for each state, decided in Core from the
// daemon's card fields (and the Task view, when the store has one). The fixture is the mock's own content.

private struct MockCards: Decodable {
    var now: Int64
    var cards: [Failable<WorkCard>]
}

private func mock() throws -> (now: Date, cards: [String: WorkCard]) {
    let url = try #require(Bundle.module.url(forResource: "mock-cards", withExtension: "json", subdirectory: "room-cards"))
    let m = try JSONDecoder().decode(MockCards.self, from: Data(contentsOf: url))
    let cards = m.cards.compactMap(\.value)
    return (Date(timeIntervalSince1970: Double(m.now) / 1000), Dictionary(uniqueKeysWithValues: cards.map { ($0.id, $0) }))
}

private func face(_ id: String) throws -> WorkCardPresentation {
    let m = try mock()
    return WorkCardPresentation(try #require(m.cards[id]), now: m.now)
}

@MainActor private func question(_ p: WorkCardPresentation) -> WorkCardPresentation.Question? {
    for case .question(let q) in p.sections { return q }
    return nil
}

@Suite("Room cards: the face of each state")
struct RoomCardFaceTests {
    @Test func theFixtureDecodesAllNineCards() throws {
        let m = try mock()
        #expect(m.cards.count == 10)
        #expect(m.cards["t-audit"]?.status == .working && m.cards["t-ask"]?.status == .asking && m.cards["t-done-1"]?.status == .done)
    }

    // MARK: Working (still 01)

    // MARK: Needs you (stills 02 and 03)

    @Test func answeredCardSaysYouChoseAndLosesTheEdge() throws {
        let p = try face("t-answered")
        #expect(p.routingLine == "Sibhimanyu asked Hazel \u{00B7} you chose \"Money first: fees and refunds\"")
        #expect(!p.edge && p.mark == .working)
        #expect(p.now == WorkCardPresentation.NowLine(verb: "reading", code: "lib/refunds.ts"))
    }

    // MARK: One working indicator

    // MARK: Plain Duck messages and the Room's words

}

// Spec 17.5. The fixture (Fixtures/room-cards/posts.json) is the shape an older daemon served in `RoomPost.card`: one full card,
// one prose post (no `card`), one card with a status this Mac does not know. The Mac decodes them (the dashboard feed reads
// `RoomCard`) but the Room no longer draws a post as a card: see `RoomMessagesTests.aPostWithACardDrawsAsAPlainDuckMessage`.
@Suite("Room cards")
struct RoomCardTests {
    private func posts() throws -> [RoomPost] {
        let url = try #require(Bundle.module.url(forResource: "posts", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode([RoomPost].self, from: Data(contentsOf: url))
    }

    @Test func aBrokenCardFallsBackToTheTextAndOverlongPointsAreCut() throws {
        let broken = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":9,"id":"x","text":"t","card":{"headline":"  ","status":"Done"}}"#.utf8))
        #expect(broken.card == nil)
        let many = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":9,"id":"x","text":"t","card":{"headline":"H","status":"Done","points":["1","2","3","4","5"]}}"#.utf8))
        #expect(many.card?.points == ["1", "2", "3", "4"])
    }

}

// Room cards, a Task that is over (the approved mock, stills 04 and 06): one message-like row with an outcome sentence, quiet chips
// and a fold of at most four bullets; consecutive done rows of one Duck share one header; bad data never shows ("0 steps", "0:00").

private func done(
    _ id: String = "t1", duck: String = "Pip", session: String = "s-pip", started: Int64 = 1_000_000, ended: Int64? = 1_130_000,
    steps: Int = 12, pr: Int? = 99, text: String? = "The footer fits at every width.", durationMs: Int64? = nil, release: String? = nil,
    view: WorkCardExtras.Outcome? = nil
) -> WorkCard {
    let moment: WorkMoment = .result(
        pr: pr.map { WorkMoment.PR(number: $0, url: "", state: .merged) }, diffstat: nil, tests: nil,
        release: release.map { WorkMoment.Release(version: $0, url: "") }, summary: nil, shipped: nil)
    return WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-\(duck)", name: duck, sessionId: session), status: .done, stepCount: steps, startedAt: started,
        endedAt: ended, moment: moment, outcome: "Done", settled: true, outcomeText: text, durationMs: durationMs, outcomeView: view)
}

private func live(_ id: String, session: String = "s-pip", started: Int64 = 1_000_000) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Working on it", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d", name: "Pip", sessionId: session), status: .working, startedAt: started, settled: false)
}

private func row(_ c: WorkCard) -> RoomItem { .work(RoomWorkRow(card: c, at: c.startedAt)) }

private func flags(_ items: [RoomItem]) -> [Bool] {
    items.compactMap { if case .work(let w) = $0 { w.continuesGroup } else { nil } }
}

private let architecture = WorkCardExtras.Outcome(
    sentence: "Architecture review done: 5 urgent fixes, mostly money and access",
    bullets: ["Refunds round down per line", "The pay link accepts an expired token", "Admins can edit their own role", "Two more, smaller", "A fifth bullet"],
    chips: [
        WorkCardExtras.Chip(kind: .report, label: "Report", target: "reports/arch.md"),
        WorkCardExtras.Chip(kind: .pr, label: "PR #153", target: "https://github.com/x/y/pull/153"),
        WorkCardExtras.Chip(kind: .steps, label: "12 steps \u{00B7} 6m"),
    ])

@Suite("A done Task as a row")
struct RoomDoneRowTests {
    @Test func theSentenceAndChipsComeFromTheDaemonsOutcome() {
        let m = RoomDoneRow(done(view: architecture))
        #expect(m.sentence == "Architecture review done: 5 urgent fixes, mostly money and access")
        #expect(m.chips.map(\.label) == ["Report", "PR #153", "12 steps \u{00B7} 6m"])
        #expect(m.chips.map(\.kind) == [.report, .pr, .steps])
        #expect(m.report?.target == "reports/arch.md")
        #expect(m.duckName == "Pip" && m.sessionId == "s-pip" && m.at == 1_130_000)
    }

    @Test func aCardThatSettlesKeepsItsRowId() {
        var c = live("t1")
        let before = RoomItem.work(RoomWorkRow(card: c, at: 1)).id
        c = done("t1")
        #expect(RoomItem.work(RoomWorkRow(card: c, at: 1)).id == before)
    }

}

/// 13.8a: a `choices` ask is one tap per option in the host's order, yes/no is two buttons, text is the reply box, and the
/// Needs-you list keeps the host's order (the Mac never sorts, a `whenever` never rises above a `now`).
@Suite struct RoomAskChoicesTests {
    private func decode(_ json: String) throws -> RoomAsk { try JSONDecoder().decode(RoomAsk.self, from: Data(json.utf8)) }

    @Test func choicesAskYieldsOneActionPerOptionInOrder() throws {
        let ask = try decode(#"""
        {"question":"Where?","format":"choices","urgency":"now","options":[
          {"letter":"A","text":"At the top"},{"letter":"B","text":"Under the field","recommended":true},{"letter":"C","text":"In a toast"}]}
        """#)
        let actions = RoomAskPlan.actions(ask)
        #expect(actions.map(\.letter) == ["A", "B", "C"])
        #expect(actions.map(\.title) == ["At the top", "Under the field", "In a toast"])
        #expect(actions.map(\.isPrimary) == [false, true, false])
        #expect(!RoomAskPlan.showsReplyBox(ask))
    }

    @Test func dashboardNeedsYouKeepsTheHostsOrderAndCarriesTheAsk() {
        func row(_ id: String) -> PondChatRow {
            var r = PondChatRow(
                id: id, title: id, agent: nil, state: .needsYou, mark: nil, lastAt: nil,
                local: SessionKey(provider: "squeak", hostSessionId: id), pondThread: nil, people: [])
            r.hostNeedsYou = true
            return r
        }
        let choices = RoomAsk(question: "Where?", options: [RoomAskOption(letter: "A", text: "Top"), RoomAskOption(letter: "B", text: "Toast")], format: .choices, urgency: .now)
        let later = RoomAsk(question: "24h?", options: [RoomAskOption(letter: "A", text: "Yes"), RoomAskOption(letter: "B", text: "No")], format: .yesno, urgency: .whenever)
        let threads = [
            RoomThread(sessionId: "pixel", title: "P", state: .waiting, ask: later),
            RoomThread(sessionId: "upma", title: "U", state: .waiting, ask: choices),
        ]
        // The Mac holds Pixel first (it is newer); the host listed Upma first. The host wins, nothing is re-sorted.
        let items = PondDashboardNeedsYou.build(
            rows: [row("pixel"), row("upma")], tasks: [], role: .owner, ownerName: nil, threads: threads, order: ["upma", "pixel"])
        #expect(items.map(\.sessionId) == ["upma", "pixel"])
        #expect(items[0].ask.map(RoomAskPlan.actions)?.map(\.letter) == ["A", "B"])
        #expect(items[0].isQuiet == false && items[0].needsDecision)
        #expect(items[1].isQuiet && !items[1].needsDecision)
    }
}

/// Canvas cards on a duck's done line: what the card says and what a tap opens.
@Suite struct RoomCanvasCardTests {
    private let json = """
    {"seq":1,"id":"p1","author":{"kind":"agent","name":"Pip"},"sessionId":"s1","kind":"done","level":"room","text":"Finished the deck",
     "canvases":[{"id":"abc123","path":"/Users/sam/app/canvases/pitch.canvas","slug":"pitch","title":"Pitch","kind":"deck","artboards":3},{"bad":true}],"at":5}
    """

    @Test func decodesCardsAndDropsBadOnes() throws {
        let post = try JSONDecoder().decode(RoomPost.self, from: Data(json.utf8))
        #expect(post.canvases.count == 1)
        #expect(post.canvases[0].title == "Pitch")
    }

}

// Room v3, a split parent's card: `children` and `moment.taskId` decode leniently, the card draws one line per sub-Task, an answer
// or approval goes to the child it belongs to, and a sub-Task that arrives with a card of its own is not drawn twice.

private func json(status: String = "working", moment: String? = nil, outcome: String? = nil, children: String? = nil) -> Data {
    var parts = [
        #""id":"t1","postId":"p1","title":"Ship the redesign","status":"\#(status)","stepCount":2"#,
        #""askedBy":{"kind":"person","id":"owner","name":"Sibhi"},"duck":{"duckId":"d1","name":"Pip","sessionId":"s-pip"}"#,
        #""startedAt":1000000,"version":1"#,
    ]
    if let moment { parts.append(#""moment":\#(moment)"#) }
    if let outcome { parts.append(#""outcome":"\#(outcome)""#) }
    if let children { parts.append(#""children":\#(children)"#) }
    return Data("{\(parts.joined(separator: ","))}".utf8)
}

private func decode(_ d: Data) throws -> WorkCard { try JSONDecoder().decode(WorkCard.self, from: d) }

private let twoChildren = """
    [{"taskId":"c1","title":"Header","duck":{"duckId":"d2","name":"Moss","sessionId":"s-moss"},"status":"working","currentStep":"Editing Header.swift","stepCount":4},
     {"taskId":"c2","title":"Footer","duck":{"duckId":"d3","name":"Reed","sessionId":"s-reed"},"status":"done","outcome":"PR #9 merged","stepCount":1}]
    """

private func child(_ id: String, status: WorkCardStatus = .working) -> WorkChild {
    WorkChild(taskId: id, title: "Sub \(id)", duck: WorkDuck(duckId: "d-\(id)", name: "D\(id)", sessionId: "s-\(id)"), status: status, stepCount: 1)
}

private func parent(
    _ id: String = "t1", status: WorkCardStatus = .working, moment: WorkMoment? = nil, momentTaskId: String? = nil, outcome: String? = nil,
    children: [WorkChild] = [], version: Int = 1
) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Parent", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d1", name: "Pip", sessionId: "s-pip"), status: status, stepCount: 2, startedAt: 1_000_000, moment: moment,
        outcome: outcome, version: version, children: children, momentTaskId: momentTaskId)
}

@Suite("Work card: split parent")
struct RoomSplitCardTests {
    @Test func decodesChildrenAndMomentTaskId() throws {
        let c = try decode(json(
            status: "asking", moment: #"{"kind":"question","requestId":"r9","text":"Which?","options":["A","B"],"taskId":"c1"}"#, children: twoChildren))
        #expect(c.children.map(\.taskId) == ["c1", "c2"])
        #expect(c.children[0].duck?.sessionId == "s-moss" && c.children[0].currentStep == "Editing Header.swift" && c.children[0].stepCount == 4)
        #expect(c.children[1].status == .done && c.children[1].outcome == "PR #9 merged")
        #expect(c.momentTaskId == "c1" && c.actTaskId == "c1")
    }

    @Test func askingChildSendsButtonsToTheChild() {
        let q = WorkMoment.question(requestId: "r9", text: "Which?", options: ["A", "B"], freeText: true, answered: nil)
        let c = parent(status: .asking, moment: q, momentTaskId: "c1", children: [child("c1", status: .asking)])
        let p = WorkCardPresentation(c)
        #expect(p.actTaskId == "c1")
        #expect(c.target(for: .answer(requestId: "r9", choice: "A", text: nil)) == "c1")
        #expect(c.target(for: .allowRequest(requestId: "r9")) == "c1" && c.target(for: .denyRequest(requestId: "r9")) == "c1")
        // Ship and Retry belong to the parent.
        #expect(c.target(for: .ship) == "t1" && c.target(for: .retry) == "t1")
        // Without a moment taskId everything goes to the card's own Task.
        #expect(parent(status: .asking, moment: q).target(for: .answer(requestId: "r9", choice: "A", text: nil)) == "t1")
        // The composer's answering offer names the child too.
        #expect(RecipientChip.plan(draft: "A", duckNames: [], cards: [c]).offer?.cardId == "c1")
    }

    @Test func rowIdsStayWhenAChildChanges() {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [], latestSeq: 0, threads: [], turns: [], tasks: [task(parent(children: [child("c1"), child("c2")]))]))
        func ids() -> [String] { RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 2_000), calendar: utc, owner: "Sibhi").map(\.id) }
        let before = ids()
        f.upsert(job: task(parent(children: [child("c1", status: .done), child("c2", status: .asking)], version: 2)))
        #expect(ids() == before)
        #expect(f.jobs.first?.card?.children.map(\.status) == [.done, .asking])
        // The child's press ends when the parent's next version lands.
        f.upsert(job: task(parent(status: .asking, moment: .question(requestId: "r", text: "?", options: ["A"], freeText: false, answered: nil), momentTaskId: "c2", children: [child("c2", status: .asking)], version: 3)))
        f.beginJob("c2", action: .answer(requestId: "r", choice: "A", text: nil))
        f.upsert(job: task(parent(status: .working, momentTaskId: nil, children: [child("c2")], version: 4)))
        #expect(f.jobLocal["c2"] == nil)
    }
}

// Room v3: a work card's file chips carry `+N -M` when the daemon counted them, and an artifact's thumbnail may be a
// `data:` URI the Mac decodes itself.

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

@Suite struct WorkCardCountsTests {
    @Test func fileDecodesBothCounts() throws {
        let f = try decode(WorkFile.self, #"{"path":"Footer.swift","edited":true,"added":12,"removed":3}"#)
        #expect(f == WorkFile(path: "Footer.swift", edited: true, added: 12, removed: 3))
    }

}

// 29.1. Fixtures/room-cards/task-milestones.json is byte for byte src/shared/fixtures/task-milestones.json, which the web draws
// too (webapp/test/task-milestones.test.tsx; a vitest check keeps the two copies equal). The host decided the points; the Mac only draws.
@Suite("Task card Milestones")
struct TaskMilestonesTests {
    private func fixture() throws -> RoomTask {
        let url = try #require(Bundle.module.url(forResource: "task-milestones", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode(RoomTask.self, from: Data(contentsOf: url))
    }

    @Test func theFixtureDecodesItsPointsAndDetails() throws {
        let task = try fixture()
        #expect(task.milestonePoints == ["Done: draw the icons", "Pull request #41 is merged", "Version 2.4.0 is released", "Next: update the website"])
        #expect(task.milestoneDetails == "Done: sketch the set\nDone: draw the icons\nPull request #41 is merged\nVersion 2.4.0 is released")
    }

}

@Suite struct RoomPolishTests {
    @Test func failedAnswerRestoresTheCard() {
        #expect(RoomAskAnswer.error(.done) == nil)
        #expect(RoomAskAnswerState.sending(choice: "A").isLocked && RoomAskAnswerState.sent(choice: "A").isLocked)
        #expect(!RoomAskAnswerState.failed("x").isLocked && !RoomAskAnswerState.ready.isLocked)
        #expect(RoomAskAnswer.error(.refused(reason: "already resolved")) == "Couldn\u{2019}t send your answer. already resolved")
        #expect(RoomAskAnswer.error(.failed(reason: "")) == "Couldn\u{2019}t send your answer. Try again.")
        #expect(RoomAskAnswer.error(SendResult.accepted(via: "native")) == nil)
        #expect(RoomAskAnswer.error(SendResult.notSent(reason: "offline")) != nil)
        #expect(RoomAskAnswer.error(SendResult.uncertain(reason: "timeout")) != nil)
        #expect(RoomAskAnswer.error(nil as SendResult?) != nil)
    }

}
