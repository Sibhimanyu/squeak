import CoreGraphics
import Foundation
import ImageIO
import Testing

@testable import SqueakMacCore

// Work-state rebuild, lane L6 (Mac Core): the decoders for WorkState's views, the card fields and the `work` and `attention`
// frames, read from JSON the daemon's own code wrote (Fixtures/work-state, `src/native/work-state/mac-fixtures.test.ts`);
// `WorkStore` and `AttentionStore` and their ordering; the one at-bottom rule; the screen reporter; the jump-pill rule.

private func fixture(_ name: String, in dir: String = "work-state") throws -> Data {
    let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: dir))
    return try Data(contentsOf: url)
}

private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(type, from: Data(json.utf8))
}

private struct PondWork: Decodable {
    var tasks: [Work.TaskView]
    var ducks: [Work.DuckView]
    struct Frame: Decodable { var kind: String; var id: String }
    var frames: [JSONValue]
}

@MainActor
private func task(_ id: String, version: Int, k: String = "queued", pond: String = "p1") throws -> Work.TaskView {
    try decode(Work.TaskView.self, #"{"id":"\#(id)","pond":"\#(pond)","status":{"k":"\#(k)"},"origin":"task","version":\#(version),"changedAt":\#(version * 10)}"#)
}

private func duck(_ id: String, version: Int, working: Bool, pond: String = "p1", session: String = "s1") throws -> Work.DuckView {
    try decode(Work.DuckView.self, #"{"id":"\#(id)","pond":"\#(pond)","sessionId":"\#(session)","working":\#(working),"ducklings":[],"version":\#(version),"changedAt":\#(version * 10)}"#)
}

// MARK: - Decoders

@Suite struct WorkViewDecodingTests {
    @Test func theDaemonsViewsDecodeInEveryStatus() throws {
        let pond = try JSONDecoder().decode(PondWork.self, from: fixture("pond-work"))
        let byId = Dictionary(uniqueKeysWithValues: pond.tasks.map { ($0.id, $0) })
        #expect(byId["t-queued"]?.status == .queued)
        guard case .working(let now, let ducklings)? = byId["t-working"]?.status else { Issue.record("t-working is not working"); return }
        #expect(now == "Read lib/fees.ts")
        #expect(ducklings.map(\.name) == ["Scout", "Cartographer"] && ducklings.map(\.state) == [.running, .done])
        let route = try #require(byId["t-working"]?.routing)
        #expect(route.duck == .existing && route.by == .decider && route.duckId == "duck-a" && route.lastWorkedAt == 1_799_900_000_000)
        #expect(route.reason == "worked on the fee table")
        guard case .needsYou(let need, _)? = byId["t-ask"]?.status else { Issue.record("t-ask is not needsYou"); return }
        #expect(need == .question(requestId: "r1", text: "Round half up or to even?", options: ["Half up", "To even"], recommended: 0))
        guard case .needsYou(let approval, _)? = byId["t-approve"]?.status else { Issue.record("t-approve is not needsYou"); return }
        #expect(approval == .approval(requestId: "r2", command: "gh release create 2.51.0", why: "Create the release"))
        #expect(approval.isDecision && need.isDecision)
        guard case .done(let outcome)? = byId["t-done"]?.status else { Issue.record("t-done is not done"); return }
        #expect(outcome.sentence == "Footer fixed." && outcome.bullets == ["Sticks to the bottom", "No layout shift"])
        #expect(outcome.chips == [Work.Chip(kind: .file, label: "Footer.swift", ref: "Footer.swift"), Work.Chip(kind: .pr, label: "PR #214")])
        #expect(byId["t-dropped"]?.status == .dropped)
        #expect(byId["t-done"]?.status.isOver == true && byId["t-ask"]?.status.isOver == false)
        #expect(byId["t-working"]?.duckId == "duck-a" && byId["t-working"]?.sessionId == "chat-a" && byId["t-working"]?.origin == .task)
        // Ducks: the working one carries its Ducklings.
        let ducks = Dictionary(uniqueKeysWithValues: pond.ducks.map { ($0.id, $0) })
        #expect(ducks["duck-a"]?.working == true && ducks["duck-a"]?.ducklings.count == 2 && ducks["duck-a"]?.taskId == "t-working")
        #expect(ducks["duck-b"]?.need == need)
    }

    @Test func workFramesDecodeByKind() throws {
        let raw = try JSONSerialization.jsonObject(with: fixture("pond-work")) as? [String: Any]
        let frames = try #require(raw?["frames"] as? [[String: Any]])
        let decoded = try frames.map { try #require(Work.Frame.decode(JSONSerialization.data(withJSONObject: $0))) }
        guard case .task(let t) = decoded[0], case .duck(let d) = decoded[1] else { Issue.record("frame kinds"); return }
        #expect(t.id == "t-working" && d.id == "duck-a" && d.working)
        // A kind this app does not know, or a view it cannot read, is no frame.
        #expect(Work.Frame.decode(Data(#"{"kind":"pond","id":"x","view":{"id":"x"}}"#.utf8)) == nil)
        #expect(Work.Frame.decode(Data(#"{"kind":"task","id":"x","view":{"nope":1}}"#.utf8)) == nil)
        #expect(Work.Frame.decode(Data("not json".utf8)) == nil)
    }

    @Test func aWordThisAppDoesNotKnowIsUnknownNeverAnError() throws {
        let v = try decode(Work.TaskView.self, """
        {"id":"t","pond":"p","status":{"k":"levitating"},"origin":"carrier-pigeon","routing":{"duck":"clone","duckId":"d","reason":"r","by":"oracle"},
         "held":{"plan":"someday"},"pr":{"number":3,"state":"vaporised"},"version":2,"changedAt":5}
        """)
        #expect(v.status == .unknown && v.origin == .unknown)
        #expect(v.routing?.duck == .unknown && v.routing?.by == .unknown)
        #expect(v.held?.plan == .unknown && v.pr?.state == .unknown)
        let s = try decode(Work.Status.self, #"{"k":"needsYou","need":{"kind":"telepathy"},"ducklings":[{"id":"d","name":"x","status":"zzz"}]}"#)
        guard case .needsYou(let need, let ducklings) = s else { Issue.record("status"); return }
        #expect(need == .unknown && !need.isDecision && ducklings.first?.state == .unknown)
        #expect(try decode(Work.Chip.self, #"{"kind":"hologram","label":"x"}"#).kind == .unknown)
    }

    @Test func everyNewFieldIsOptionalForAnOlderDaemon() throws {
        let v = try decode(Work.TaskView.self, #"{"id":"t","status":{"k":"queued"},"version":1}"#)
        #expect(v.routing == nil && v.held == nil && v.duckId == nil && v.sessionId == nil && v.pr == nil && v.pond == "")
        let d = try decode(Work.DuckView.self, #"{"id":"d"}"#)
        #expect(!d.working && d.ducklings.isEmpty && d.need == nil && d.taskId == nil)
        // A Task row from a daemon with no WorkState: no `work`; a page with no `attention`.
        let row = try decode(RoomTask.self, #"{"id":"t","messageId":"m","state":"waiting"}"#)
        #expect(row.work == nil && row.card == nil)
        #expect(try decode(RoomPage.self, #"{"posts":[],"latestSeq":0}"#).attention == nil)
        // Bullets are capped at four; a bad entry drops itself.
        let o = try decode(Work.Outcome.self, #"{"sentence":"s","bullets":["1","2","3","4","5",7],"chips":[{"kind":"pr","label":"x"},5]}"#)
        #expect(o.bullets == ["1", "2", "3", "4"] && o.chips.count == 1)
    }

    @Test func aRoomTaskCarriesItsWorkView() throws {
        let row = try decode(RoomTask.self, """
        {"id":"t","messageId":"m","state":"working","work":{"id":"t","pond":"p","status":{"k":"working","now":"Run tests","ducklings":[]},"origin":"outside","version":4,"changedAt":9}}
        """)
        #expect(row.work?.id == "t" && row.work?.version == 4 && row.work?.origin == .outside)
        #expect(row.work?.status == .working(now: "Run tests", ducklings: []))
    }

    @Test func theCardsNewFieldsDecode() throws {
        let tasks = try JSONDecoder().decode([Failable<RoomTask>].self, from: fixture("work-cards", in: "room-v3")).compactMap(\.value)
        let cards = Dictionary(uniqueKeysWithValues: tasks.compactMap { t in t.card.map { (t.id, $0) } })
        #expect(cards["working"]?.now?.verb != nil)
        guard case .question(_, let text, let options, let rec)? = cards["asking-question"]?.need else { Issue.record("need"); return }
        #expect(!text.isEmpty && !options.isEmpty && (rec == nil || rec! < options.count))
        let done = try #require(cards["result-open-pr"]?.outcomeView)
        #expect(done.bullets.count <= 4 && !done.chips.isEmpty && done.chips.allSatisfy { $0.kind != .unknown })
        #expect(cards["failure"]?.need.map { if case .failures = $0 { true } else { false } } == true)
        // Absent on an older daemon's card: empty, never an error.
        let bare = try decode(WorkCard.self, """
        {"id":"t","postId":"p","title":"x","askedBy":{"kind":"person","id":"o","name":"O"},"duck":{"duckId":"d","name":"Pip","sessionId":"s"},"status":"working","stepCount":0,"files":[],"startedAt":1,"decisions":[],"version":1}
        """)
        #expect(bare.routing == nil && bare.now == nil && bare.ducklings.isEmpty && bare.need == nil && bare.outcomeView == nil && bare.duck.colourSeed == nil)
        // The card's Duck colour seed and Ducklings.
        let full = try decode(WorkCard.self, """
        {"id":"t","postId":"p","title":"x","askedBy":{"kind":"person","id":"o","name":"O"},"duck":{"duckId":"d","id":"d","name":"Pip","sessionId":"s","colourSeed":"seed-9"},
         "status":"working","stepCount":2,"files":[],"startedAt":1,"decisions":[],"version":3,
         "routing":{"duck":"existing","lastWorkedAt":5,"reason":"fees","chose":"Half up"},"now":{"verb":"reading","code":"lib/fees.ts"},
         "ducklings":[{"name":"Scout","state":"running"},{"name":"Map","state":"done"}],"ducklingsDone":1,"ducklingsTotal":2}
        """)
        #expect(full.duck.colourSeed == "seed-9" && full.routing == WorkCardExtras.Routing(duck: .existing, lastWorkedAt: 5, reason: "fees", chose: "Half up"))
        #expect(full.now == WorkCardExtras.Now(verb: "reading", code: "lib/fees.ts"))
        #expect(full.ducklings.map(\.state) == [.running, .done] && full.ducklingsDone == 1 && full.ducklingsTotal == 2)
    }
}

@Suite struct AttentionDecodingTests {
    private struct Doc: Decodable {
        var pond: AttentionView
        var thread: AttentionView
        var chat: AttentionView
        var waitingPond: AttentionView
        var page: RoomAttention
    }

    @Test func theDaemonsViewsAndPageDecode() throws {
        let doc = try JSONDecoder().decode(Doc.self, from: fixture("attention"))
        #expect(doc.pond.unread == 2 && doc.pond.mentions == 1 && doc.pond.divider == 0 && doc.pond.mark == .unread)
        #expect(doc.thread.unread == 1 && doc.thread.divider == nil && doc.thread.mark == .unread)
        #expect(doc.chat.mark == nil && doc.chat.unread == 0)
        #expect(doc.waitingPond.mark == .waiting && doc.waitingPond.needsYou == 1)
        #expect(doc.page.pond == doc.pond && doc.page.threads["duck-1"] == doc.thread && doc.page.header?.working == 1)
    }

    @Test func theUnreadRouteTheScreenReplyAndTheFrameDecode() throws {
        let raw = try #require(try JSONSerialization.jsonObject(with: fixture("attention")) as? [String: Any])
        let route = try JSONSerialization.data(withJSONObject: try #require(raw["unreadRoute"]))
        struct R: Decodable { var ponds: [RoomReadState] }
        let state = try #require(JSONDecoder().decode(R.self, from: route).ponds.first)
        #expect(state.projectId == "pond-1" && state.unread == 2 && state.mention?.author == "Asha")
        #expect(state.attention?.mark == .unread && state.header != nil)
        let reply = AttentionScreenReply.decode(try JSONSerialization.data(withJSONObject: try #require(raw["screenReply"])))
        #expect(reply[.pond("pond-1")]?.divider == 0 && reply[.thread("duck-1")]?.unread == 1)
        let frameJSON = try #require(raw["frame"])
        let frame = try #require(AttentionFrame.decode(JSONSerialization.data(withJSONObject: frameJSON)))
        #expect(frame.scope == .pond("pond-1") && frame.view.unread == 2)
        // A scope this app cannot read, or a body that is no view, is skipped.
        #expect(AttentionFrame.decode(Data(#"{"scope":"galaxy:1","unread":1}"#.utf8)) == nil)
        #expect(AttentionScreenReply.decode(Data(#"{"views":{"galaxy:1":{"unread":1},"pond:p":{"unread":4}}}"#.utf8)).keys.map(\.description) == ["pond:p"])
    }

    @Test func aMarkWordThisAppDoesNotKnowDrawsNoMark() throws {
        let v = try decode(AttentionView.self, #"{"readUpTo":1,"latestSeq":2,"unread":1,"mentions":0,"needsYou":0,"divider":null,"mark":"sparkle"}"#)
        #expect(v.mark == .unknown && PondMark(v) == nil)
        // An older daemon's unread entry has no `attention`: it still decodes.
        let old = try decode(RoomReadState.self, #"{"projectId":"p","readUpTo":3,"notifiedUpTo":null,"latestSeq":5,"unread":2,"mentions":0,"mention":null}"#)
        #expect(old.attention == nil && old.header == nil && old.unread == 2)
        #expect(AttentionScope("thread:duck-1") == .thread("duck-1") && AttentionScope("nowhere") == nil && AttentionScope("pond:") == nil)
    }
}

// MARK: - Stores

@MainActor
@Suite struct WorkStoreTests {
    @Test func anOlderVersionNeverOverwritesANewerOne() throws {
        let store = WorkStore()
        #expect(store.apply(task: try task("t", version: 5, k: "working")))
        #expect(!store.apply(task: try task("t", version: 3, k: "queued")))
        #expect(store.task("t")?.version == 5 && store.task("t")?.status == .working(now: nil, ducklings: []))
        // The same version again changes nothing; a newer one replaces.
        #expect(!store.apply(task: try task("t", version: 5, k: "dropped")))
        #expect(store.apply(task: try task("t", version: 6, k: "dropped")) && store.task("t")?.status == .dropped)
        // Ducks follow the same rule.
        #expect(store.apply(duck: try duck("d", version: 4, working: true)))
        #expect(!store.apply(duck: try duck("d", version: 2, working: false)))
        #expect(store.duck("d")?.working == true && store.isWorking(duck: "d"))
        #expect(store.apply(duck: try duck("d", version: 7, working: false)) && !store.isWorking(duck: "d"))
    }

    @Test func aFrameThatArrivesLateDoesNotTakeANewerPageBack() throws {
        let store = WorkStore()
        var row = try decode(RoomTask.self, #"{"id":"t","messageId":"m","state":"working"}"#)
        row.work = try task("t", version: 9, k: "working")
        store.load(tasks: [row])
        #expect(!store.apply(.task(try task("t", version: 8, k: "queued"))))
        #expect(store.task("t")?.version == 9)
        #expect(store.apply(.task(try task("t", version: 10, k: "dropped"))) && store.task("t")?.status == .dropped)
        // A row from an older daemon (no `work`) adds nothing.
        store.load(tasks: [try decode(RoomTask.self, #"{"id":"u","messageId":"m","state":"waiting"}"#)])
        #expect(store.task("u") == nil)
    }

    @Test func itIsKeyedByTaskAndDuckAndReadablePerPondAndChat() throws {
        let store = WorkStore()
        store.apply(task: try task("a", version: 1, pond: "p1"))
        store.apply(task: try task("b", version: 2, pond: "p1"))
        store.apply(task: try task("c", version: 1, pond: "p2"))
        store.apply(duck: try duck("d1", version: 1, working: true, pond: "p1", session: "chat-1"))
        #expect(store.tasks(inPond: "p1").map(\.id) == ["b", "a"])
        #expect(store.ducks(inPond: "p2").isEmpty && store.duck(sessionId: "chat-1")?.id == "d1")
        store.forget(pond: "p1")
        #expect(store.tasks.keys.sorted() == ["c"] && store.ducks.isEmpty)
    }
}

@MainActor
@Suite struct AttentionStoreTests {
    private func view(read: Int, latest: Int, unread: Int = 0, mentions: Int = 0, needs: Int = 0, divider: Int? = nil, mark: AttentionView.Mark? = nil) -> AttentionView {
        AttentionView(readUpTo: read, latestSeq: latest, unread: unread, mentions: mentions, needsYou: needs, divider: divider, mark: mark)
    }

    @Test func aPondShowsOneMarkAndTheDaemonsOrderDecidesWhich() {
        let store = AttentionStore()
        // A Pond that waits on you, has unread and is working shows the waiting mark and only that one.
        store.apply(view(read: 1, latest: 9, unread: 5, needs: 2, mark: .waiting), scope: .pond("p1"))
        #expect(store.pondMark(projectId: "p1") == .waiting(2))
        store.apply(view(read: 1, latest: 10, unread: 5, mark: .unread), scope: .pond("p2"))
        #expect(store.pondMark(projectId: "p2") == .unread(count: 5, mention: false) && store.pondMark(projectId: "p2")?.badgeText == "5")
        store.apply(view(read: 4, latest: 4, mark: .working), scope: .pond("p3"))
        store.apply(view(read: 4, latest: 4, mark: .error), scope: .pond("p4"))
        store.apply(view(read: 4, latest: 4), scope: .pond("p5"))
        #expect(store.pondMark(projectId: "p3") == .working && store.pondMark(projectId: "p4") == .error && store.pondMark(projectId: "p5") == nil)
        #expect(store.pondMark(projectId: "nope") == nil && store.pondMark(projectId: nil) == nil)
        store.apply(view(read: 1, latest: 10, unread: 120, mentions: 1, mark: .unread), scope: .pond("p6"))
        #expect(store.pondMark(projectId: "p6")?.badgeText == "@99+")
    }

    @Test func aRoomOnScreenAtTheBottomGivesNoMarkAndNoDivider() {
        let store = AttentionStore()
        store.apply(view(read: 4, latest: 6, unread: 2, mark: .unread), scope: .pond("p"))
        #expect(store.pondMark(projectId: "p") != nil)
        // The Room comes on screen at the bottom: the daemon reads it and answers; the Mac draws that.
        store.apply(screen: [.pond("p"): view(read: 6, latest: 6, divider: nil)])
        #expect(store.pondMark(projectId: "p") == nil && store.divider(.pond("p")) == nil)
        let items = [RoomItem.day(id: "d", label: "Today")]
        #expect(RoomUnread.insert(into: items, after: store.divider(.pond("p"))?.after, count: store.divider(.pond("p"))?.count ?? 0) == items)
        // An arrival into a Room shown at the bottom is read on arrival: the view the daemon sends has no unread and no divider.
        store.apply(view(read: 7, latest: 7), scope: .pond("p"))
        #expect(store.pondMark(projectId: "p") == nil && store.divider(.pond("p")) == nil)
    }

    @Test func theDividerSaysHowManyWereUnreadWhenItWasFixedEvenAfterTheyAreRead() {
        let store = AttentionStore()
        store.apply(view(read: 5, latest: 9, unread: 3, mark: .unread), scope: .pond("p"))   // the page, before the Room is on screen
        // The screen report fixes the divider and reads at once: the answer has no unread left.
        store.apply(screen: [.pond("p"): view(read: 9, latest: 9, unread: 0, divider: 5)])
        let d = store.divider(.pond("p"))
        #expect(d?.after == 5 && d?.count == 3)
        // Gone when the scope leaves the screen.
        store.apply(view(read: 9, latest: 9, divider: nil), scope: .pond("p"))
        #expect(store.divider(.pond("p")) == nil)
        // A divider with no earlier view says at least one.
        store.apply(view(read: 20, latest: 22, unread: 0, divider: 20), scope: .pond("q"))
        #expect(store.divider(.pond("q"))?.count == 1)
    }

    @Test func theDividerSplitsTheGroupItFallsInAndSkipsYourOwnWords() throws {
        func message(_ id: String, seq: Int) -> RoomMessage {
            var m = RoomMessage(id: id, at: Int64(seq) * 1000, author: .person("Pip"), parts: [.text(id, .normal)])
            m.seq = seq
            return m
        }
        let theirs = RoomItem.group(RoomMessageGroup(author: .person("Pip"), messages: [message("a", seq: 1), message("b", seq: 2), message("c", seq: 3)]))
        let out = RoomUnread.insert(into: [theirs], after: 1, count: 2)
        #expect(out.count == 3)
        guard case .group(let before) = out[0], case .unread(let n) = out[1], case .group(let after) = out[2] else { Issue.record("shape"); return }
        #expect(before.messages.map(\.id) == ["a"] && n == 2 && after.messages.map(\.id) == ["b", "c"] && before.id == "a")
        #expect(RoomUnread.insert(into: [theirs], after: nil, count: 2) == [theirs] && RoomUnread.insert(into: [theirs], after: 1, count: 0) == [theirs])
        #expect(RoomUnread.insert(into: [theirs], after: 3, count: 1) == [theirs])
        // Your own new words never earn the divider.
        var mine = message("m", seq: 4)
        mine.author = .me
        let own = RoomItem.group(RoomMessageGroup(author: .me, messages: [mine]))
        #expect(RoomUnread.insert(into: [own], after: 1, count: 1) == [own])
        #expect(RoomUnread.label(3) == "3 new")
    }

    @Test func anOlderViewIsDroppedAndAReadNeverComesBack() {
        let store = AttentionStore()
        store.apply(view(read: 9, latest: 9), scope: .pond("p"))
        #expect(!store.apply(view(read: 4, latest: 6, unread: 2, mark: .unread), scope: .pond("p")))      // an older page
        #expect(!store.apply(view(read: 5, latest: 9, unread: 4, mark: .unread), scope: .pond("p")))      // same latest, less read
        #expect(store.pond("p")?.readUpTo == 9 && store.pondMark(projectId: "p") == nil)
        #expect(store.apply(view(read: 9, latest: 12, unread: 3, mark: .unread), scope: .pond("p")))
        #expect(store.pondMark(projectId: "p") == .unread(count: 3, mention: false))
    }

    @Test func aChatsUnreadDotIsTheDaemonsAndMarkingAsksTheDaemon() {
        let store = AttentionStore()
        var read: [AttentionScope] = [], unread: [AttentionScope] = []
        store.onMarkRead = { read.append($0) }
        store.onMarkUnread = { unread.append($0) }
        #expect(!store.isUnread(chat: "c1"))
        store.apply(view(read: 4, latest: 5, unread: 1), scope: .chat("c1"))
        #expect(store.isUnread(chat: "c1"))
        store.setChat("c1", seen: true)
        #expect(read == [.chat("c1")])
        store.apply(screen: [.chat("c1"): view(read: 5, latest: 5)])
        #expect(!store.isUnread(chat: "c1"))
        // Marking as unread holds nothing locally: the dot appears only when the daemon's view says so.
        store.setChat("c1", seen: false)
        #expect(unread == [.chat("c1")] && !store.isUnread(chat: "c1"))
        // The daemon's answer reads less than what is held (same latest, earlier readUpTo): it replaces, a page read would not.
        store.apply(authoritative: [.chat("c1"): view(read: 4, latest: 5, unread: 1)])
        #expect(store.isUnread(chat: "c1"))
        #expect(!store.apply(view(read: 5, latest: 5), scope: .chat("c1")) == false)
    }

    @Test func theAlwaysOnStreamsSnapshotAndAttentionFrames() throws {
        let json = """
        {"ponds":[
          {"id":"p1","work":{"tasks":[{"id":"t1","pond":"p1","status":{"k":"working","now":"Read a.ts","ducklings":[]},"origin":"task","version":3,"changedAt":5}],
                             "ducks":[{"id":"d1","pond":"p1","sessionId":"s1","working":true,"ducklings":[],"version":2,"changedAt":4}]},
           "attention":{"pond:p1":{"readUpTo":2,"latestSeq":6,"unread":4,"mentions":0,"needsYou":1,"mark":"waiting"},
                        "thread:d1":{"readUpTo":0,"latestSeq":1,"unread":1,"mentions":0,"needsYou":0,"mark":"unread"},
                        "bogus:x":{"readUpTo":0,"latestSeq":0}}},
          {"id":"p2","attention":{"pond:p2":{"readUpTo":0,"latestSeq":0,"unread":0,"mentions":0,"needsYou":0}}}
        ]}
        """
        let snap = try #require(WorkSnapshot.decode(Data(json.utf8)))
        #expect(snap.ponds.map(\.id) == ["p1", "p2"])
        #expect(snap.ponds[0].tasks.map(\.id) == ["t1"] && snap.ponds[0].ducks.map(\.id) == ["d1"])
        #expect(Set(snap.ponds[0].attention.keys) == [.pond("p1"), .thread("d1")])
        #expect(snap.ponds[1].tasks.isEmpty && snap.ponds[1].attention[.pond("p2")] != nil)
        #expect(WorkSnapshot.decode(Data("[]".utf8)) == nil)
    }

    @Test @MainActor func aSnapshotFillsBothStoresAndAReconnectReplacesWhatTheDaemonSaysNow() throws {
        let first = try #require(WorkSnapshot.decode(Data(#"{"ponds":[{"id":"p1","work":{"tasks":[{"id":"t1","pond":"p1","status":{"k":"queued"},"version":2}],"ducks":[]},"attention":{"pond:p1":{"readUpTo":6,"latestSeq":6,"unread":0,"mentions":0,"needsYou":0}}}]}"#.utf8)))
        let work = WorkStore(), attention = AttentionStore()
        work.apply(snapshot: first); attention.apply(snapshot: first)
        #expect(work.task("t1")?.version == 2 && attention.pond("p1")?.readUpTo == 6)
        // A reconnect after the person marked the Pond unread elsewhere: the snapshot reads less, and it wins.
        let again = try #require(WorkSnapshot.decode(Data(#"{"ponds":[{"id":"p1","work":{"tasks":[{"id":"t1","pond":"p1","status":{"k":"queued"},"version":1}],"ducks":[]},"attention":{"pond:p1":{"readUpTo":5,"latestSeq":6,"unread":1,"mentions":0,"needsYou":0,"mark":"unread"}}}]}"#.utf8)))
        work.apply(snapshot: again); attention.apply(snapshot: again)
        #expect(attention.pond("p1")?.unread == 1 && attention.pondMark(projectId: "p1") == .unread(count: 1, mention: false))
        #expect(work.task("t1")?.version == 2)   // work keeps the newer version
    }

    @Test @MainActor func theStreamsFramesParseAndOnlyGitEventsAreGit() throws {
        let frame = try #require(AttentionFrame.decode(Data(#"{"scope":"thread:d1","readUpTo":1,"latestSeq":3,"unread":2,"mentions":0,"needsYou":0,"mark":"unread"}"#.utf8)))
        let store = AttentionStore()
        store.apply(AttentionFrame(scope: .thread("d1"), view: view(read: 3, latest: 3)))
        store.apply(frame)
        #expect(store.thread("d1")?.unread == 2)
        #expect(RepoStreamEvent.connected.isGit && RepoStreamEvent.changed(projectId: "p", workspaceId: nil).isGit)
        #expect(!RepoStreamEvent.attention(frame).isGit)
    }

    @Test func pageRouteAndFramesFillItAndAMentionIsAnnounced() throws {
        let store = AttentionStore()
        var mentions: [String] = []
        var changes = 0
        store.onMention = { mentions.append($0) }
        store.onChange = { changes += 1 }
        let page = RoomAttention(pond: view(read: 1, latest: 4, unread: 1, mark: .unread), threads: ["d1": view(read: 0, latest: 2, unread: 2, mark: .unread)], header: AttentionHeader(working: 2, needsYou: 1))
        store.apply(page: page, pond: "p")
        #expect(store.pond("p")?.unread == 1 && store.thread("d1")?.unread == 2 && store.header(pond: "p") == AttentionHeader(working: 2, needsYou: 1))
        store.apply(AttentionFrame(scope: .pond("p"), view: view(read: 1, latest: 5, unread: 2, mentions: 1, mark: .unread)))
        #expect(mentions == ["p"] && changes >= 3)
        // The unread route from an older daemon (no `attention`) still gives the row its mark.
        store.apply(unread: [RoomReadState(projectId: "old", readUpTo: 2, latestSeq: 6, unread: 4, mentions: 0)])
        #expect(store.pondMark(projectId: "old") == .unread(count: 4, mention: false))
        store.apply(unread: [RoomReadState(projectId: "new", latestSeq: 3, unread: 1, attention: view(read: 2, latest: 3, unread: 1, needs: 1, mark: .waiting), header: AttentionHeader(working: 0, needsYou: 1))])
        #expect(store.pondMark(projectId: "new") == .waiting(1) && store.header(pond: "new")?.needsYou == 1)
    }
}

// MARK: - The one at-bottom rule and the jump pill

@Suite struct AtBottomTests {
    @Test func theEndOfTheContentIsTheBottomWithinATolerance() {
        #expect(AtBottom.isAtBottom(offset: 200, content: 1000, viewport: 800))                 // exactly at the end
        #expect(AtBottom.isAtBottom(offset: 193, content: 1000, viewport: 800))                 // 7 pt short: still the end
        #expect(!AtBottom.isAtBottom(offset: 180, content: 1000, viewport: 800))                // 20 pt short
        #expect(AtBottom.isAtBottom(offset: 260, content: 1000, viewport: 800))                 // rubber-banded past the end
        #expect(!AtBottom.isAtBottom(offset: 0, content: 5000, viewport: 800))
        #expect(AtBottom.isAtBottom(offset: 100, content: 5000, viewport: 800, tolerance: 4200) )
        #expect(AtBottom.isAtBottom(distanceFromBottom: 0) && AtBottom.isAtBottom(distanceFromBottom: -12) && !AtBottom.isAtBottom(distanceFromBottom: 40))
    }

    @Test func contentThatFitsTheViewportIsAlwaysAtTheBottom() {
        #expect(AtBottom.isAtBottom(offset: 0, content: 400, viewport: 800))
        #expect(AtBottom.isAtBottom(offset: 0, content: 806, viewport: 800))
        #expect(!AtBottom.isAtBottom(offset: 0, content: 830, viewport: 800))
    }

    /// Findings, root cause 3: a relayout fired the sentinel's `onDisappear` while it was still visible and nothing set it back. The
    /// rule is a function of the geometry asked for each time, so the answer after the relayout is right whatever came between.
    @Test func aRelayoutCannotLeaveItStuckOnAStaleAnswer() {
        func at(_ offset: Double, _ content: Double, _ viewport: Double) -> Bool { AtBottom.isAtBottom(offset: offset, content: content, viewport: viewport) }
        #expect(at(200, 1000, 800))                         // at the bottom
        #expect(at(0, 0, 0))                                // mid-relayout: nothing measured yet. Never "not at the bottom".
        #expect(at(200, 1000, 800))                         // laid out again with the same geometry: at the bottom, as before
        #expect(!at(200, 1300, 800))                        // content grew under a reader who did not move: the end moved away
        #expect(at(500, 1300, 800))                         // the reader (or a follow) reached the new end
        #expect(at(300, 1100, 800))                         // content shrank and the offset still reaches the end
        #expect(at(0, 700, 800))                            // shrank to less than a screen
        #expect(at(.nan, 1000, 800))                        // garbage in is "at the bottom", not a stuck "away"
    }

    @Test func theTranscriptFollowAsksTheSameRule() {
        var follow = TranscriptFollow()
        follow.handle(.userScrolled(distanceFromBottom: TranscriptFollow.reattachDistance))
        #expect(follow.following)
        follow.handle(.userScrolled(distanceFromBottom: TranscriptFollow.reattachDistance + 1))
        #expect(!follow.following)
    }

    @Test func theJumpPillShowsOnlyOffTheBottomWithSomethingNewerThanSeen() {
        #expect(!AttentionView.jumpPillVisible(atBottom: true, latestSeq: 9, seenSeq: 4))     // at the bottom: never
        #expect(!AttentionView.jumpPillVisible(atBottom: false, latestSeq: 9, seenSeq: 9))    // nothing newer than seen
        #expect(AttentionView.jumpPillVisible(atBottom: false, latestSeq: 9, seenSeq: 4))
        let view = AttentionView(readUpTo: 4, latestSeq: 9, unread: 3, mark: .unread)
        #expect(RoomJump.plan(atBottom: true, view: view) == nil)
        #expect(RoomJump.plan(atBottom: false, view: AttentionView(readUpTo: 9, latestSeq: 9)) == nil)
        #expect(RoomJump.plan(atBottom: false, view: view) == RoomJump.Plan(label: "3 new messages", count: 3))
        #expect(RoomJump.plan(atBottom: false, view: AttentionView(readUpTo: 8, latestSeq: 9, unread: 1)) == RoomJump.Plan(label: "1 new message", count: 1))
        // The feed holds a newer post than the daemon's view knows yet: the pill still has a reason.
        #expect(RoomJump.plan(atBottom: false, view: AttentionView(readUpTo: 9, latestSeq: 9), latestSeq: 10) == RoomJump.Plan(label: RoomCopy.jumpToLatest, count: 0))
    }
}

// MARK: - The screen reporter

private final class FakeScreenPort: AttentionScreenPort, @unchecked Sendable {
    struct Call: Equatable { var conn: String; var shown: [AttentionShown] }
    private let lock = NSLock()
    private var recorded: [Call] = []
    private var failures = 0
    private var answer: [AttentionScope: AttentionView] = [:]
    var calls: [Call] { lock.withLock { recorded } }
    func failNext(_ n: Int = 1) { lock.withLock { failures = n } }
    func reply(_ views: [AttentionScope: AttentionView]) { lock.withLock { answer = views } }

    func putScreen(conn: String, shown: [AttentionShown]) async throws -> [AttentionScope: AttentionView] {
        let (fail, views) = lock.withLock { () -> (Bool, [AttentionScope: AttentionView]) in
            if failures > 0 { failures -= 1; return (true, [:]) }
            recorded.append(Call(conn: conn, shown: shown))
            return (false, answer)
        }
        if fail { throw NativeHostError.hostDown }
        return views
    }
}

@MainActor
@Suite struct ScreenReporterTests {
    private func waitFor(_ condition: () -> Bool) async {
        for _ in 0..<400 where !condition() { try? await Task.sleep(for: .milliseconds(2)) }
    }

    private func rig(onViews: @escaping @MainActor ([AttentionScope: AttentionView]) -> Void = { _ in }) -> (ScreenReporter, FakeScreenPort, ManualClock) {
        let port = FakeScreenPort(), clock = ManualClock()
        return (ScreenReporter(port: port, clock: clock, conn: "mac-test", onViews: onViews), port, clock)
    }

    @Test func aBurstOfScrollingSendsOnceAfterTheDebounce() async {
        let (reporter, port, clock) = rig()
        reporter.appear(.pond("p"), through: 4, atBottom: false)
        for y in 5...12 { reporter.settle(.pond("p"), through: y, atBottom: y == 12) }
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.05)                                    // not yet: 100 ms has not passed
        try? await Task.sleep(for: .milliseconds(30))
        #expect(port.calls.isEmpty)
        clock.advance(0.06)
        await waitFor { !port.calls.isEmpty }
        #expect(port.calls == [.init(conn: "mac-test", shown: [AttentionShown(scope: .pond("p"), through: 12, atBottom: true)])])
        #expect(ScreenReporter.debounce == .milliseconds(100))
    }

    @Test func appearSettleAndDisappearEachReportTheWholeShownList() async {
        let (reporter, port, clock) = rig()
        reporter.appear(.pond("p"), through: 3, atBottom: true)
        reporter.appear(.thread("d"), through: 8, atBottom: false)
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { port.calls.count == 1 }
        #expect(port.calls[0].shown.map(\.scope) == [.pond("p"), .thread("d")])
        reporter.settle(.thread("d"), through: 8, atBottom: true)
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { port.calls.count == 2 }
        #expect(port.calls[1].shown.last == AttentionShown(scope: .thread("d"), through: 8, atBottom: true))
        reporter.disappear(.thread("d"))
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { port.calls.count == 3 }
        #expect(port.calls[2].shown.map(\.scope) == [.pond("p")])
        reporter.clear()
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { port.calls.count == 4 }
        #expect(port.calls[3].shown.isEmpty && port.calls.allSatisfy { $0.conn == "mac-test" })
    }

    @Test func theSameReportAgainSendsNothing() async {
        let (reporter, port, clock) = rig()
        reporter.appear(.pond("p"), through: 3, atBottom: true)
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { port.calls.count == 1 }
        reporter.settle(.pond("p"), through: 3, atBottom: true)
        try? await Task.sleep(for: .milliseconds(30))
        #expect(clock.sleeping == 0 && port.calls.count == 1 && reporter.sentCount == 1)
    }

    @Test func theDaemonsAnswerGoesToTheStore() async {
        let store = AttentionStore()
        let (reporter, port, clock) = rig(onViews: { store.apply(screen: $0) })
        port.reply([.pond("p"): AttentionView(readUpTo: 7, latestSeq: 7)])
        store.apply(AttentionView(readUpTo: 4, latestSeq: 7, unread: 3, mark: .unread), scope: .pond("p"))
        #expect(store.pondMark(projectId: "p") != nil)
        reporter.appear(.pond("p"), through: 7, atBottom: true)
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { store.pondMark(projectId: "p") == nil }
        #expect(store.pond("p")?.readUpTo == 7)
    }

    @Test func aFailedReportIsSentAgainWithTheNextChange() async {
        let (reporter, port, clock) = rig()
        port.failNext()
        reporter.appear(.pond("p"), through: 3, atBottom: true)
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        try? await Task.sleep(for: .milliseconds(30))
        #expect(port.calls.isEmpty)
        reporter.settle(.pond("p"), through: 4, atBottom: true)
        await waitFor { clock.sleeping == 1 }
        clock.advance(0.11)
        await waitFor { port.calls.count == 1 }
        #expect(port.calls[0].shown == [AttentionShown(scope: .pond("p"), through: 4, atBottom: true)])
    }
}

// MARK: - Quick send: capture to attachments

private func png(width: Int = 64, height: Int = 48, gray: UInt8 = 120) -> Data {
    let space = CGColorSpaceCreateDeviceRGB()
    let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    ctx.setFillColor(CGColor(red: CGFloat(gray) / 255, green: 0.4, blue: 0.7, alpha: 1))
    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
    let image = ctx.makeImage()!
    let out = NSMutableData()
    let dest = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, image, nil)
    CGImageDestinationFinalize(dest)
    return out as Data
}

@Suite struct QuickSendAttachmentTests {
    @Test func aCaptureBecomesAScreenChipWithAThumbnailAndTheRoomUploadType() throws {
        var tray = QuickSendAttachments()
        let idAdded = tray.add(QuickSendCapture(mode: .screen, png: png(), sourceApp: "Safari"))
        let id = try #require(idAdded)
        let chip = try #require(tray.chips.first)
        #expect(chip.id == id && chip.kind == .screen && chip.name == "Screen \u{00B7} Safari.png" && chip.label == "Screen \u{00B7} Safari")
        #expect(chip.size == tray.outgoing[0].data.count && chip.size > 0)
        #expect(ImageAttachments.kind(of: try #require(chip.thumbnail)) == "png")
        // The same bytes the Room composer uploads: an image with this chip's id.
        let up = try #require(tray.outgoing.first)
        #expect(up.id == id && up.kind == .image && up.name == chip.name && up.width == 64 && up.height == 48)
        guard case .array(let wire) = RoomAttachmentDraft.wire(tray.outgoing), case .object(let first)? = wire.first else { Issue.record("wire"); return }
        #expect(first["name"]?.string == chip.name && first["data"]?.string == up.data.base64EncodedString())
    }

    @Test func aRegionCaptureWithNoAppNameStillHasAName() throws {
        var tray = QuickSendAttachments()
        tray.add(QuickSendCapture(mode: .region, png: png(), sourceApp: "  "))
        #expect(tray.chips.first?.name == "Region.png")
    }

    @Test func pickedFilesBecomeFileChipsWithNoThumbnail() throws {
        var tray = QuickSendAttachments()
        tray.addFile(name: "../notes/report.txt", data: Data("hello".utf8))
        let chip = try #require(tray.chips.first)
        #expect(chip.kind == .file && chip.name == "report.txt" && chip.size == 5 && chip.thumbnail == nil)
        #expect(tray.outgoing[0].kind == .file)
    }

    @Test func aChipIsRemovedByIdAndNothingElseGoes() throws {
        var tray = QuickSendAttachments()
        let screenAdded = tray.add(QuickSendCapture(png: png(), sourceApp: "Notes"))
        let screen = try #require(screenAdded)
        let fileAdded = tray.addFile(name: "a.txt", data: Data("a".utf8))
        let file = try #require(fileAdded)
        tray.remove(screen)
        #expect(tray.chips.map(\.id) == [file] && tray.outgoing.map(\.id) == [file])
        tray.remove(UUID())
        #expect(tray.chips.count == 1)
        tray.clear()
        #expect(tray.isEmpty && tray.outgoing.isEmpty)
    }

    @Test func somethingThatIsNotAnImageIsRefusedWithASentence() {
        var tray = QuickSendAttachments()
        #expect(tray.add(QuickSendCapture(png: Data("not a picture".utf8), sourceApp: "X")) == nil)
        #expect(tray.isEmpty && tray.error == "Squeak could not read that capture.")
        tray.addFile(name: "empty.txt", data: Data())
        #expect(tray.isEmpty && tray.error?.contains("empty") == true)
        #expect(tray.addFile(name: "ok.txt", data: Data("x".utf8)) != nil && tray.error == nil)
    }

    @Test func limitsMatchTheRoomComposer() {
        var tray = QuickSendAttachments()
        for i in 0..<RoomAttachmentLimits.maxImages { #expect(tray.add(QuickSendCapture(png: png(gray: UInt8(10 + i)), sourceApp: "A\(i)")) != nil) }
        #expect(tray.add(QuickSendCapture(png: png(), sourceApp: "Z")) == nil && tray.error?.contains("screens") == true)
        for i in 0..<RoomAttachmentLimits.maxFiles { tray.addFile(name: "f\(i).txt", data: Data("x".utf8)) }
        #expect(tray.addFile(name: "one-more.txt", data: Data("x".utf8)) == nil && tray.chips.count == RoomAttachmentLimits.maxImages + RoomAttachmentLimits.maxFiles)
        #expect(tray.canSend(text: "") && QuickSendAttachments().canSend(text: " ") == false && QuickSendAttachments().canSend(text: "hi"))
    }

    @Test func theMentionablesAndThePondsDecodeFromTheDaemonsJSON() throws {
        let raw = try #require(try JSONSerialization.jsonObject(with: fixture("quick-send")) as? [String: Any])
        let m = try JSONDecoder().decode(QuickSendInputs.Mentionables.self, from: JSONSerialization.data(withJSONObject: try #require(raw["mentionables"])))
        #expect(m.ducks == [QuickSendInputs.Duck(id: "duck-1", name: "Pip", colourSeed: "seed-pip", open: true)] && m.members.isEmpty)
        #expect(m.matching("pi").ducks.count == 1 && m.matching("x").ducks.isEmpty && m.matching("").ducks.count == 1)
        let ponds = QuickSendInputs.decodePonds(try JSONSerialization.data(withJSONObject: try #require(raw["ponds"])))
        #expect(ponds.map(\.name) == ["app", "site"] && ponds[0].lastActiveAt == 1_800_000_000_000)
        #expect(QuickSendInputs.decodePonds(Data("{}".utf8)).isEmpty)
    }
}
