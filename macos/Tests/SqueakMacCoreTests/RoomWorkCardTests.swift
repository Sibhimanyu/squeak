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
private let posix = Locale(identifier: "en_US_POSIX")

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

    @Test func momentsDecode() throws {
        guard case .question(let rid, _, let opts, let free, let answered) = try #require(try fixtureCard("asking-question").moment) else { Issue.record("question"); return }
        #expect(rid == "req-q" && opts == ["Merge now", "Wait for #214"] && free && answered == nil)
        guard case .approval(_, _, let cmd, _) = try #require(try fixtureCard("asking-approval").moment) else { Issue.record("approval"); return }
        #expect(cmd == "scripts/notarise.sh 0.2.55")
        guard case .result(let pr, let stat, let tests, _, let summary, let shipped) = try #require(try fixtureCard("result-open-pr").moment) else { Issue.record("result"); return }
        #expect(pr?.number == 214 && pr?.state == .open && stat?.added == 40 && tests?.passed == 42 && summary != nil && shipped == nil)
        guard case .result(let merged, _, _, _, _, let sh) = try #require(try fixtureCard("result-merged").moment) else { Issue.record("merged"); return }
        #expect(merged?.state == .merged && sh?.kind == .ship && sh?.by.name == "Sibhi")
        guard case .failure(let title, _, _, let from) = try #require(try fixtureCard("failure").moment) else { Issue.record("failure"); return }
        #expect(title == "Publishing the appcast" && from == "Run publish.sh")
    }

    @Test func unknownThingsDegradeInsteadOfFailing() throws {
        let json = """
        {"id":"t","postId":"p","title":"x","status":"hovering","duck":{"duckId":"d","name":"Pip","sessionId":"s"},
         "moment":{"kind":"hologram"},"decisions":[{"kind":"teleport","choice":"c","by":{"id":"a","name":"A"},"at":5}],
         "files":[{"nope":1},{"path":"A.swift","edited":true}],"version":3}
        """
        let c = try JSONDecoder().decode(WorkCard.self, from: Data(json.utf8))
        #expect(c.status == .waiting)
        #expect(c.moment == nil)
        #expect(c.decisions.first?.kind == .other)
        #expect(c.files == [WorkFile(path: "A.swift", edited: true)])
        // One strange moment never fails the page's Task.
        let t = """
        {"id":"t","messageId":"p","text":"x","state":"working","card":{"id":"t","postId":"p","moment":{"kind":"question"}}}
        """
        let decoded = try JSONDecoder().decode(RoomTask.self, from: Data(t.utf8))
        #expect(decoded.card == nil)
    }

    @Test func taskWithoutCardKeepsNone() throws {
        let t = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t","messageId":"p","text":"x","state":"waiting"}"#.utf8))
        #expect(t.card == nil)
    }
}

@Suite("Work card: presentation")
struct WorkCardPresentationTests {
    @Test func statusWordsAndMarks() {
        #expect(WorkCardPresentation(card(status: .working)).statusWord == "Working")
        #expect(WorkCardPresentation(card(status: .asking, moment: question())).statusWord == "Needs you")
        #expect(WorkCardPresentation(card(status: .waiting)).statusWord == "Waiting")
        #expect(WorkCardPresentation(card(status: .done, outcome: "Done")).statusWord == "Done")
        #expect(WorkCardPresentation(card(status: .failed)).statusWord == "Failed")
        // The glyph animates only while working.
        for s in [WorkCardStatus.waiting, .asking, .done, .failed] { #expect(!WorkCardPresentation(card(status: s)).mark.animates) }
        #expect(WorkCardPresentation(card(status: .working)).mark.animates)
    }

    @Test func metaAndLead() {
        #expect(WorkCardPresentation(card()).meta == "Sibhi asked Pip \u{00B7} 3 steps")
        var one = card(); one.stepCount = 1
        #expect(WorkCardPresentation(one).meta == "Sibhi asked Pip \u{00B7} 1 step")
        #expect(WorkCardPresentation(card(status: .done, outcome: "Done")).elapsedLead == "Done in")
        #expect(WorkCardPresentation(card(status: .failed)).elapsedLead == "Failed after")
        #expect(WorkCardPresentation(card()).elapsedLead == nil)
    }

    @Test func elapsedClock() {
        #expect(WorkCardPresentation.clock(ms: 0) == "0:00")
        #expect(WorkCardPresentation.clock(ms: 130_000) == "2:10")
        #expect(WorkCardPresentation.clock(ms: 1_072_000) == "17:52")
        #expect(WorkCardPresentation.clock(ms: 3_725_000) == "1:02:05")
        #expect(WorkCardPresentation.clock(ms: -5) == "0:00")
        let done = card(status: .done, outcome: "Done", started: 1_000, ended: 131_000)
        #expect(WorkCardPresentation.elapsed(done, now: Date(timeIntervalSince1970: 9_999)) == "2:10")
        let running = card(started: 1_000_000)
        #expect(WorkCardPresentation.elapsed(running, now: Date(timeIntervalSince1970: 1_014)) == "0:14")
    }

    @Test func sectionsPerStatus() {
        let working = WorkCardPresentation(card(status: .working))
        #expect(working.now == WorkCardPresentation.NowLine(verb: "Running swift test", code: nil) && working.sections.isEmpty)
        #expect(!working.edge)
        // Settled and asking cards show no live step.
        #expect(WorkCardPresentation(card(status: .waiting)).sections.isEmpty)
        let asking = WorkCardPresentation(card(status: .asking, moment: question(), step: nil))
        #expect(asking.edge)
        guard case .question(let q)? = asking.sections.first else { Issue.record("question"); return }
        #expect(q.needLine == "Pip asks" && q.options.map(\.title) == ["Merge now", "Wait"] && q.freeText)
        var files = card(); files.files = [WorkFile(path: "A.swift", edited: false)]
        #expect(WorkCardPresentation(files).sections.contains(.files(files.files)))
    }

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

    @Test func answeredQuestionStampsAndDropsButtons() {
        let d = WorkDecision(kind: .answer, choice: "Wait", by: by(), at: 1_700_000_000_000)
        let c = card(status: .working, moment: question(answered: d))
        guard case .question(let q)? = WorkCardPresentation(c, calendar: utc, locale: posix).sections.last else { Issue.record("q"); return }
        #expect(q.options.isEmpty && !q.freeText)
        #expect(q.stamp?.text.replacingOccurrences(of: "\u{202F}", with: " ") == "Asha chose Wait \u{00B7} 10:13 PM")
        #expect(q.stamp?.byName == "Asha")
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

    @Test func approvalStampsAllowedOnceAndDenied() {
        let allow = WorkDecision(kind: .allow, choice: "", by: by("Dev"), at: 0)
        let deny = WorkDecision(kind: .deny, choice: "", by: by("Asha"), at: 0)
        #expect(WorkCardPresentation.stamp(allow, options: []) == "Dev allowed once")
        #expect(WorkCardPresentation.stamp(deny, options: []) == "Asha denied")
    }

    @Test func typedAnswerReadsAsReply() {
        let typed = WorkDecision(kind: .answer, choice: "wait for #214 first", by: by("Sibhi"), at: 0)
        #expect(WorkCardPresentation.stamp(typed, options: ["Merge now", "Wait"]) == "Sibhi replied \u{201C}wait for #214 first\u{201D}")
        let ship = WorkDecision(kind: .ship, choice: "Merge", by: by("Sibhi"), at: 0)
        #expect(WorkCardPresentation.stamp(ship, options: []) == "Sibhi shipped it")
        let retry = WorkDecision(kind: .retry, choice: "", by: by("Dev"), at: 0)
        #expect(WorkCardPresentation.stamp(retry, options: []) == "Dev retried")
    }

    @Test func resultButtonsShipAndOpenRules() {
        func result(url: String, state: WorkMoment.PR.State = .open, shipped: WorkDecision? = nil) -> WorkCard {
            card(status: .done, moment: .result(pr: .init(number: 214, url: url, state: state), diffstat: .init(files: 3, added: 40, removed: 9),
                                                 tests: .init(passed: 42, failed: 0, label: "swift test"), release: nil, summary: "Fits.", shipped: shipped), outcome: "Done")
        }
        guard case .result(let open)? = WorkCardPresentation(result(url: "https://example.com/pull/214")).sections.last else { Issue.record("r"); return }
        #expect(open.buttons.map(\.title) == ["Open PR", "Ship it", "Ask for changes"])
        #expect(open.buttons[1].role == .primary && open.buttons[1].kind == .act(.ship) && open.buttons[2].kind == .askChanges)
        #expect(open.prLabel == "#214" && open.prState == "Open" && open.diffstat == "+40 \u{2212}9 \u{00B7} 3 files" && open.tests == "42 passed")
        // An empty URL hides Open.
        guard case .result(let noUrl)? = WorkCardPresentation(result(url: "")).sections.last else { return }
        #expect(noUrl.buttons.map(\.title) == ["Ship it", "Ask for changes"])
        // Shipped: no Ship, no changes; the stamp says who.
        let d = WorkDecision(kind: .ship, choice: "Merge", by: by("Sibhi"), at: 0)
        guard case .result(let merged)? = WorkCardPresentation(result(url: "https://x.test/1", state: .merged, shipped: d)).sections.last else { return }
        #expect(merged.buttons.map(\.title) == ["Open PR"] && merged.stamp?.text == "Sibhi shipped it")
        // Ship in flight.
        let busy = WorkCardPresentation(result(url: "https://x.test/1"), local: RoomTaskLocal(pending: .ship))
        guard case .result(let b)? = busy.sections.last else { return }
        #expect(b.buttons.map(\.state) == [.idle, .inFlight, .disabled])  // Open PR is never blocked
    }

    @Test func releaseResultOpensRelease() {
        let c = card(status: .done, moment: .result(pr: nil, diffstat: nil, tests: nil, release: .init(version: "0.2.55", url: "https://x.test/r"), summary: nil, shipped: nil), outcome: "Released 0.2.55")
        guard case .result(let r)? = WorkCardPresentation(c).sections.last else { Issue.record("r"); return }
        #expect(r.release == "0.2.55" && r.buttons.first?.title == "Open release" && r.buttons.first?.kind == .openURL("https://x.test/r"))
        #expect(!r.buttons.contains { $0.kind == .act(.ship) })
    }

    @Test func failureOffersRetryAndChat() {
        let c = card(status: .failed, moment: .failure(title: "Publishing the appcast", detail: "403", log: "PUT -> 403", retryFrom: "Run publish.sh"), outcome: "Failed: Publishing the appcast")
        guard case .failure(let f)? = WorkCardPresentation(c).sections.last else { Issue.record("f"); return }
        #expect(f.buttons.map(\.title) == ["Retry", "Open chat"] && f.buttons[0].kind == .act(.retry) && f.buttons[1].kind == .openChat(sessionId: "s-Pip"))
        #expect(f.hint == "Retries from Run publish.sh" && f.log == "PUT -> 403")
        let busy = WorkCardPresentation(c, local: RoomTaskLocal(pending: .retry))
        guard case .failure(let b)? = busy.sections.last else { return }
        #expect(b.buttons[0].state == .inFlight)
    }

    @Test func denyBecomesRetryWithStamp() {
        let deny = WorkDecision(kind: .deny, choice: "scripts/notarise.sh", by: by("Asha"), at: 0)
        let c = card(status: .failed, moment: .failure(title: "Asha denied scripts/notarise.sh", detail: "", log: nil, retryFrom: nil), decisions: [deny])
        guard case .failure(let f)? = WorkCardPresentation(c).sections.last else { Issue.record("f"); return }
        #expect(f.buttons.first?.title == "Retry" && f.stamp?.text == "Asha denied" && f.hint == "Retries from the failed step")
    }

    @Test func retriedCardShowsWhoSteered() {
        let retry = WorkDecision(kind: .retry, choice: "", by: by("Dev"), at: 0)
        let c = card(status: .working, decisions: [retry])
        guard case .steer(let s)? = WorkCardPresentation(c).sections.last else { Issue.record("steer"); return }
        #expect(s.text == "Dev retried")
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

    @Test func taskNobodyHoldsKeepsTheOldCardAndItsPost() {
        let bare = RoomTask(id: "t9", messageId: "p2", text: "@Pip do it", state: .waiting, createdAt: 1_100_000, updatedAt: 1_100_000)
        let f = feed(posts: [person(2, "@Pip do it", at: 1_100_000)], jobs: [bare])
        #expect(!ids(f).contains("w:t9"))
        #expect(ids(f).contains("g:p2"))
    }

    @Test func cardBeforeItsPostKeepsItsPlaceWhenThePostLoads() {
        // The card sits by its own start time; its post (older page, loaded later) never moves it.
        var g = feed(posts: [person(1, "hello", at: 1_000_000), person(3, "later", at: 1_400_000)], jobs: [task(card(post: "p2", started: 1_200_000))])
        let before = ids(g)
        #expect(before == ["g:p1", "w:t1", "g:p3"].filter { before.contains($0) } || before.firstIndex(of: "w:t1")! < before.firstIndex(of: "g:p3")!)
        _ = g.receive(person(2, "@Pip fix", at: 1_200_000))
        #expect(ids(g).filter { $0.hasPrefix("w:") || $0.hasPrefix("g:p1") || $0.hasPrefix("g:p3") } == before.filter { $0.hasPrefix("w:") || $0.hasPrefix("g:p1") || $0.hasPrefix("g:p3") })
        let all = items(g)
        let k = all.firstIndex { $0.id == "w:t1" }!
        if case .group(let b) = all[k - 1], case .group(let a) = all[k + 1] { #expect(b.messages.last?.id == "p1" && a.messages.first?.id == "p3") } else { Issue.record("neighbours") }
        for v in 2...6 { g.upsert(job: task(card(post: "p2", version: v, started: 1_200_000))) }
        #expect(items(g).firstIndex { $0.id == "w:t1" } == k)
    }

    @Test func oldSettledCardsDoNotStackAtTheBottom() {
        let old = [card("a", post: "pa", status: .done, outcome: "ok", started: 1_100_000, ended: 1_150_000), card("b", post: "pb", status: .done, outcome: "ok", started: 1_300_000, ended: 1_350_000)]
        let f = feed(posts: [person(1, "one", at: 1_000_000), person(2, "two", at: 1_200_000), person(3, "three", at: 1_400_000)], jobs: old.map { task($0) })
        let r = ids(f)
        #expect(r.firstIndex(of: "w:a")! < r.firstIndex(of: "g:p2")!)
        #expect(r.firstIndex(of: "w:b")! > r.firstIndex(of: "g:p2")! && r.firstIndex(of: "w:b")! < r.firstIndex(of: "g:p3")!)
        #expect(r.last != "w:a" && r.last != "w:b")
    }

    @Test func cardOlderThanTheLoadedRowsWaitsThenAppearsInPlace() {
        var f = feed(posts: [person(5, "five", at: 2_000_000), person(6, "six", at: 2_100_000)], jobs: [task(card("old", post: "p1", started: 1_000_000))])
        f.hasMoreBefore = true
        #expect(!ids(f).contains("w:old"))
        let rowsBefore = f.rows.map(\.id)
        f.prepend(page: RoomPage(posts: [person(3, "three", at: 900_000), person(4, "four", at: 1_100_000)], latestSeq: 6, threads: [], turns: [], tasks: []), pageSize: 50)
        #expect(f.rows.map(\.id).suffix(rowsBefore.count) == rowsBefore[...])
        let r = ids(f)
        #expect(r.firstIndex(of: "g:p3")! < r.firstIndex(of: "w:old")! && r.firstIndex(of: "w:old")! < r.firstIndex(of: "g:p4")!)
    }

    @Test func fiftyRapidUpdatesKeepOrderAmongPosts() {
        var f = feed(posts: [person(1, "a", at: 1_000_000), person(3, "c", at: 1_400_000)], jobs: [task(card(post: "p2", started: 1_200_000))])
        let first = ids(f)
        for v in 2...51 { f.upsert(job: task(card(post: "p2", version: v, started: 1_200_000))) }
        #expect(ids(f) == first)
    }

    @Test func postBeforeCardIsStableWhenCardArrives() {
        var f = feed(posts: [person(1, "hello", at: 1_000_000), person(2, "@Pip fix", at: 1_100_000), person(3, "later", at: 1_200_000)])
        #expect(ids(f).contains("g:p1"))
        f.upsert(job: task(card(post: "p2", started: 1_100_000)))
        let rows = items(f)
        let k = rows.firstIndex { $0.id == "w:t1" }!
        if case .group(let b) = rows[k - 1], case .group(let a) = rows[k + 1] { #expect(b.messages.last?.id == "p1" && a.messages.first?.id == "p3") } else { Issue.record("neighbours") }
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

    @Test func equalVersionWithNewerUpdatedAtTakesTheNewFieldsBesideTheCard() {
        var f = feed(jobs: [task(card(version: 5, step: "five"))])
        var richer = task(card(version: 5, step: "five")); richer.replyCount = 3; richer.updatedAt += 10
        f.upsert(job: richer)
        #expect(f.jobs.first?.replyCount == 3)
        // An older version never lands, even with a later updatedAt; an identical duplicate changes nothing.
        var stale = task(card(version: 4, step: "four")); stale.replyCount = 9; stale.updatedAt = 99_999_999
        f.upsert(job: stale)
        f.upsert(job: richer)
        #expect(f.jobs.first?.replyCount == 3 && f.jobs.first?.card?.version == 5)
        var older = richer; older.replyCount = 1; older.updatedAt -= 5
        f.upsert(job: older)
        #expect(f.jobs.first?.replyCount == 3)
    }

    @Test func fiftyRapidUpdatesStayOneRowWithStableIds() {
        var f = feed(posts: [person(1, "@Pip fix", at: 1_000_000)], jobs: [task(card(post: "p1"))])
        let first = ids(f)
        for v in 2...51 { f.upsert(job: task(card(post: "p1", version: v, step: "step \(v)"))) }
        #expect(ids(f) == first)
        #expect(items(f).filter { $0.id == "w:t1" }.count == 1)
        guard case .work(let w)? = items(f).first(where: { $0.id == "w:t1" }) else { Issue.record("row"); return }
        #expect(w.card.version == 51 && w.card.currentStep == "step 51")
        #expect(f.jobs.count == 1)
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

    /// With no `settled` field a card follows WorkState's rule from its status: done and failed are over, a card that waits on a person
    /// never is (a PR still open does not hold a done card).
    @Test func settledFollowsTheCardsStatusWhenTheFieldIsAbsent() {
        #expect(WorkCardPresentation.isSettled(landed("a", ended: 5)))
        #expect(!WorkCardPresentation.isSettled(card(status: .working)))
        #expect(!WorkCardPresentation.isSettled(card(status: .asking, moment: question(), outcome: "x")))
        let openPR = card(status: .done, moment: .result(pr: .init(number: 2, url: "", state: .open), diffstat: nil, tests: nil, release: nil, summary: nil, shipped: nil), outcome: "Done")
        #expect(WorkCardPresentation.isSettled(openPR))
        let failed = card(status: .failed, moment: .failure(title: "t", detail: "d", log: nil, retryFrom: nil), outcome: "Failed: t")
        #expect(WorkCardPresentation.isSettled(failed))
        // The three-failures rule asks the person: not over.
        var asking = failed
        asking.need = .failures(reason: "Publishing the appcast", count: 3)
        #expect(!WorkCardPresentation.isSettled(asking))
    }

    /// The daemon decides "settled" and sends it: the Mac draws the field, whatever its own rule would say. Only a card with
    /// no field falls back to WorkState's rule from its status.
    @Test func settledIsDrawnFromTheFieldAndFallsBackOnlyWhenAbsent() throws {
        var openPR = card(status: .done, moment: .result(pr: .init(number: 2, url: "", state: .open), diffstat: nil, tests: nil, release: nil, summary: nil, shipped: nil), outcome: "Done")
        #expect(WorkCardPresentation.isSettled(openPR))  // absent: a done card is over, whatever its PR says
        openPR.settled = false
        #expect(!WorkCardPresentation.isSettled(openPR))  // the field wins over the status rule
        openPR.settled = true
        #expect(WorkCardPresentation.isSettled(openPR))
        var merged = landed("a", ended: 5)
        merged.settled = false
        #expect(!WorkCardPresentation.isSettled(merged))  // and the other way round
        let base = #"{"id":"t","postId":"p","title":"x","status":"done","duck":{"duckId":"d","name":"Pip","sessionId":"s"},"outcome":"Done","version":3"#
        let sent = try JSONDecoder().decode(WorkCard.self, from: Data((base + #","settled":false}"#).utf8))
        #expect(sent.settled == false && !WorkCardPresentation.isSettled(sent))
        let older = try JSONDecoder().decode(WorkCard.self, from: Data((base + "}").utf8))
        #expect(older.settled == nil && WorkCardPresentation.isSettled(older))
    }

    /// The fixture is what the daemon sends: every card carries `settled`, and the old rule agrees with it (one definition, two readers).
    @Test func theDaemonsSettledAgreesWithTheFallbackRuleOnEveryFixtureCard() throws {
        for card in try fixtureTasks().compactMap(\.card) {
            let sent = try #require(card.settled)
            var bare = card
            bare.settled = nil
            #expect(WorkCardPresentation.isSettled(bare) == sent, "\(card.id)")
            #expect(WorkCardPresentation.isSettled(card) == sent, "\(card.id)")
        }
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

    @Test func foldKeepsTheRowIdAndSaysOutcomeAndAge() {
        let c = landed("a", ended: 1_000)
        let out = RoomWorkFold.apply(to: [row(c)], seenAt: 99_999)
        #expect(out.map(\.id) == ["w:a"])
        #expect(WorkCardPresentation.foldLine(c) == "Fix the footer \u{00B7} PR #1 merged")
        #expect(WorkCardPresentation.foldAge(c, now: Date(timeIntervalSince1970: 1 + 65)) == "1m")
        #expect(WorkCardPresentation.foldDone(c))
        var plain = c; plain.outcome = nil
        #expect(WorkCardPresentation.foldLine(plain) == "Fix the footer")
    }
}

@Suite("Recipient chip")
struct RecipientChipTests {
    private let ducks = ["Pip", "Bean", "Ruby 2"]

    @Test func defaultsToRoom() {
        let p = RecipientChip.plan(draft: "", duckNames: ducks, cards: [])
        #expect(p.base == "To Room" && p.offer == nil && p.newWorkFor == nil)
        #expect(RecipientChip.plan(draft: "good morning", duckNames: ducks, cards: []).base == "To Room")
    }

    @Test func duckMentionIsNewWork() {
        #expect(RecipientChip.plan(draft: "@Pip fix the footer", duckNames: ducks, cards: []).base == "To Pip \u{00B7} new work")
        #expect(RecipientChip.plan(draft: "please @bean look", duckNames: ducks, cards: []).newWorkFor == "Bean")
        #expect(RecipientChip.plan(draft: "@Ruby 2 hi", duckNames: ducks, cards: []).newWorkFor == "Ruby 2")
        // Not a mention: an email, a longer word, a different name.
        #expect(RecipientChip.plan(draft: "mail me a@pip.dev", duckNames: ducks, cards: []).newWorkFor == nil)
        #expect(RecipientChip.plan(draft: "@Pipette hi", duckNames: ducks, cards: []).newWorkFor == nil)
        #expect(RecipientChip.plan(draft: "@", duckNames: ducks, cards: []).base == "To Room")
    }

    @Test func oneOpenQuestionOffersAnswering() {
        let q = card("q1", status: .asking, moment: question(), duck: "Pip")
        let typing = RecipientChip.plan(draft: "wait for 214", duckNames: ducks, cards: [q])
        #expect(typing.base == "To Room")
        #expect(typing.offerLabel == "To Pip \u{00B7} answering")
        #expect(typing.label(answering: true) == "To Pip \u{00B7} answering" && typing.label(answering: false) == "To Room")
        // Nothing typed, nothing offered.
        #expect(RecipientChip.plan(draft: "  ", duckNames: ducks, cards: [q]).offer == nil)
        // Two open questions: ambiguous, no offer. An answered or approval card is not a question to answer.
        let q2 = card("q2", status: .asking, moment: question(), duck: "Bean")
        #expect(RecipientChip.plan(draft: "hi", duckNames: ducks, cards: [q, q2]).offer == nil)
        let approval = card("a1", status: .asking, moment: .approval(requestId: "r", text: "", command: nil, answered: nil))
        #expect(RecipientChip.plan(draft: "hi", duckNames: ducks, cards: [approval]).offer == nil)
        let answered = card("q3", status: .working, moment: question(answered: WorkDecision(kind: .answer, choice: "Wait", by: by(), at: 1)))
        #expect(RecipientChip.plan(draft: "hi", duckNames: ducks, cards: [answered]).offer == nil)
        // Naming a Duck is new work, not an answer.
        #expect(RecipientChip.plan(draft: "@Bean hi", duckNames: ducks, cards: [q]).offer == nil)
    }

    @Test func sendingAnswersOrPosts() {
        let q = card("q1", status: .asking, moment: question())
        let plan = RecipientChip.plan(draft: "wait", duckNames: ducks, cards: [q])
        #expect(RecipientChip.send(plan, answering: true, text: "wait") == .answer(cardId: "q1", requestId: "r1", text: "wait"))
        #expect(RecipientChip.send(plan, answering: false, text: "wait") == .room("wait"))
        let none = RecipientChip.plan(draft: "wait", duckNames: ducks, cards: [])
        #expect(RecipientChip.send(none, answering: true, text: "wait") == .room("wait"))
    }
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

    @Test func decodesItemsAndTargets() throws {
        let d = try #require(AwayDigest.decode(Data(json.utf8)))
        #expect(d.items.map(\.kind) == [.needsYou, .landed, .failed, .messages, .other])
        #expect(d.items[0].target == .card("t1") && d.items[0].sessionId == "s1")
        #expect(d.items[3].target == .post("p9") && d.items[2].target == nil)
        #expect(d.needsYouCount == 1 && d.needsLine == "1 needs you" && !d.isEmpty)
    }

    @Test func emptyHasNoHeader() throws {
        let d = try #require(AwayDigest.decode(Data(#"{"since": 5, "items": []}"#.utf8)))
        #expect(d.isEmpty && AwayState().shows(d) == false)
        #expect(AwayState().shows(nil) == false)
        #expect(AwayDigest.decode(Data("nope".utf8)) == nil)
        #expect(try #require(AwayDigest.decode(Data("{}".utf8))).isEmpty)
    }

    @Test func dismissIsLocalToTheVisit() throws {
        let d = try #require(AwayDigest.decode(Data(json.utf8)))
        var s = AwayState()
        #expect(s.shows(d))
        s.collapsed = true
        #expect(s.shows(d))
        s.dismissed = true
        #expect(!s.shows(d))
        // A new visit starts fresh.
        #expect(AwayState().shows(d))
    }

    @Test func awayDuration() {
        let d = AwayDigest(since: 1_000_000_000_000, items: [])
        func at(_ s: Double) -> Date { Date(timeIntervalSince1970: 1_000_000_000 + s) }
        #expect(d.away(now: at(20)) == "just now")
        #expect(d.away(now: at(14 * 60)) == "14m")
        #expect(d.away(now: at(2 * 3600 + 14 * 60)) == "2h 14m")
        #expect(d.away(now: at(3 * 3600)) == "3h")
        #expect(d.away(now: at(27 * 3600)) == "1d 3h")
        #expect(AwayDigest(since: 0).away(now: at(1)) == nil)
    }
}

@Suite("Work card actions")
struct WorkCardActionTests {
    private func obj(_ a: RoomTaskAction) -> [String: NativeJSON] {
        guard case .object(let o) = a.body else { return [:] }
        return o
    }

    @Test func wireShapes() {
        #expect(obj(.answer(requestId: "r", choice: "Wait", text: nil)) == ["action": .string("answer"), "requestId": .string("r"), "choice": .string("Wait")])
        #expect(obj(.answer(requestId: "r", choice: nil, text: "hold on")) == ["action": .string("answer"), "requestId": .string("r"), "text": .string("hold on")])
        #expect(obj(.allowRequest(requestId: "r")) == ["action": .string("allow"), "requestId": .string("r")])
        #expect(obj(.denyRequest(requestId: "r")) == ["action": .string("deny"), "requestId": .string("r")])
        #expect(obj(.ship) == ["action": .string("ship")])
        #expect(obj(.changes(text: "bigger")) == ["action": .string("changes"), "text": .string("bigger")])
        #expect(obj(.retry) == ["action": .string("retry")])
        // The older claim answers keep their shape (no requestId).
        #expect(obj(.allow) == ["action": .string("allow")])
        #expect(obj(.deny) == ["action": .string("deny")])
    }

    @Test func newActionsCarryNoPlaceOrTrim() {
        let b = RoomTaskAction.ship.body(place: .new(branch: "x"), include: ["m"])
        guard case .object(let o) = b else { return }
        #expect(o["place"] == nil && o["messageIds"] == nil)
    }
}
