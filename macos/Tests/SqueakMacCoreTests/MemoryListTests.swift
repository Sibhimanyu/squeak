import Foundation
import Testing
@testable import SqueakMacCore

// Slice 10.4: the Memory list (spec 10). The model orders and words what the daemon sends (no parsing of lines), the
// request shapes are pinned through the transport seam, a Member's view is read-only, the rail dot reads
// `/state.pondMemory`, and opening the popout posts `/memory/seen`.

private final class Tape: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var log: [HTTPRequest] = []
    let reply: String
    init(_ reply: String) { self.reply = reply }
    var requests: [HTTPRequest] { lock.withLock { log } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { log.append(request) }
        return HTTPResponse(status: 200, body: Data(reply.utf8))
    }
}

private func client(_ t: Tape) -> NativeHostClient {
    NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" }, sendRetryDelays: [])
}

private func body(_ r: HTTPRequest?) -> String {
    guard let b = r?.body, let o = try? JSONSerialization.jsonObject(with: b),
          let d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) else { return "-" }
    return String(decoding: d, as: UTF8.self)
}

private let now = Date(timeIntervalSince1970: 1_800_000_000)
private func ms(_ ago: TimeInterval) -> Int { Int((now.timeIntervalSince1970 - ago) * 1000) }

private func entry(_ id: String, _ text: String, by: String, name: String = "", task: String? = nil, created: TimeInterval, used: TimeInterval? = nil, branch: String? = nil, count: Int? = nil, duckId: String? = nil, topic: String? = nil, isNew: Bool? = nil) -> String {
    let t = task.map { #","taskTitle":"\#($0)""# } ?? ""
    let d = duckId.map { #","duckId":"\#($0)""# } ?? ""
    let b = branch.map { #","branch":"\#($0)""# } ?? ""
    let c = count.map { #","useCount":\#($0)"# } ?? ""
    let tp = topic.map { #","topic":"\#($0)""# } ?? ""
    let nw = isNew.map { #","isNew":\#($0)"# } ?? ""
    return #"{"id":"\#(id)","text":"\#(text)","by":{"kind":"\#(by)","name":"\#(name)"\#(t)\#(d)},"createdAt":\#(ms(created)),"lastUsedAt":\#(ms(used ?? created)),"pinned":\#(by == "person")\#(b)\#(c)\#(tp)\#(nw)}"#
}

private let topicsJSON = #"[{"id":"run","label":"How to run it"},{"id":"preferences","label":"Your preferences"},{"id":"watch","label":"Watch out for"},{"id":"people","label":"People and access"},{"id":"other","label":"Other"}]"#

private func memory(_ rows: [String], topics: String? = nil) throws -> NativeMemory {
    let t = topics.map { #","topics":\#($0)"# } ?? ""
    let json = #"{"entries":[\#(rows.joined(separator: ","))],"maxEntries":40,"maxChars":6000\#(t)}"#
    return try JSONDecoder().decode(NativeMemory.self, from: Data(json.utf8))
}

@Suite struct MemoryListTests {
    private func sample() throws -> NativeMemory {
        try memory([
            entry("a", "Run the app with npm run dev.", by: "duck", name: "Upma", task: "Zoom setup", created: 2 * 86_400, used: 3600),
            entry("b", "Asha likes short commit messages.", by: "person", created: 7 * 86_400, used: 86_400),
            entry("c", "Tests sit next to the code.", by: "duck", name: "Kiwi", created: 3 * 86_400, used: 60),
            entry("d", "Newest.", by: "duck", name: "Kiwi", created: 120, used: 120),
        ])
    }

    @Test func listsNewestFirstWithTheAuthorLine() throws {
        let m = MemoryListModel(try sample(), canEdit: true, now: now)
        #expect(m.rows.map(\.id) == ["d", "a", "c", "b"])
        #expect(m.rows.map(\.authorName) == ["Kiwi", "Upma", "Kiwi", "You"])
        #expect(m.rows[1].task == "while doing \u{2018}Zoom setup\u{2019}")
        #expect(m.rows[3].task == nil)
    }

    @Test func wordsWhenItWasWrittenAndUsedOnlyOnceUsed() throws {
        let m = MemoryListModel(try memory([
            entry("a", "t", by: "duck", name: "Upma", created: 2 * 86_400, count: 3),
            entry("b", "t", by: "person", created: 7 * 86_400, count: 1),
            entry("d", "t", by: "duck", name: "Kiwi", created: 120, count: 0),
            entry("e", "t", by: "duck", name: "Kiwi", created: 130),
        ]), canEdit: true, now: now)
        #expect(m.rows.map(\.when) == ["2 minutes ago", "2 minutes ago", "2 days ago", "1 week ago"])
        #expect(m.rows.map(\.used) == [nil, nil, "used 3 times", "used 1 time"])
    }

    @Test func aDuckWithNoNameIsAnEarlierNoteNeverADuckWhoCannotBeNamed() throws {
        let m = try memory([entry("x", "t", by: "duck", name: "Pip", created: 10), entry("y", "t2", by: "duck", created: 5)])
        let rows = MemoryListModel(m, canEdit: true, now: now).rows
        #expect(rows.map(\.authorName) == ["Earlier note", "Pip"])
        #expect(rows[0].author == .earlier)
    }

    @Test func aMatchedDuckKeepsItsIdForTheAvatar() throws {
        let m = try memory([entry("x", "t", by: "duck", name: "Pip", created: 10, duckId: "d1")])
        #expect(MemoryListModel(m, canEdit: true, now: now).rows[0].author == .duck(name: "Pip", id: "d1"))
    }

    @Test func theStreamIsAShortQuietChip() throws {
        let m = try memory([
            entry("a", "t", by: "duck", name: "Pip", created: 10, branch: "sibhimanyu/heresay-fix"),
            entry("b", "t", by: "duck", name: "Pip", created: 9, branch: "crash-reports"),
            entry("c", "t", by: "duck", name: "Pip", created: 8),
        ])
        let list = MemoryListModel(m, canEdit: true, now: now)
        #expect(list.rows.map(\.branch) == [nil, "crash-reports", "heresay-fix"])
        #expect(list.branchChoices == ["crash-reports", "heresay-fix"])
    }

    @Test func searchAndFiltersNarrowTheListInOrder() throws {
        let list = MemoryListModel(try sample(), canEdit: true, now: now)
        #expect(list.whoChoices == [.everyone, .you, .duck("Kiwi"), .duck("Upma")])
        #expect(list.rows(matching: .init()).map(\.id) == ["d", "a", "c", "b"])
        #expect(list.rows(matching: .init(who: .you)).map(\.id) == ["b"])
        #expect(list.rows(matching: .init(who: .duck("kiwi"))).map(\.id) == ["d", "c"])
        #expect(list.rows(matching: .init(query: "  TESTS ")).map(\.id) == ["c"])
        #expect(list.rows(matching: .init(query: "zoom")).map(\.id) == ["a"])
        #expect(list.rows(matching: .init(query: "nothing like this")).isEmpty)
        #expect(!MemoryListModel.Filter().isActive && MemoryListModel.Filter(who: .you).isActive)
    }

    @Test func onePointerTrackerFindsTheRowUnderIt() {
        let spans = ["a": MemoryHover.Span(top: 0, bottom: 40), "b": MemoryHover.Span(top: 42, bottom: 90)]
        #expect(MemoryHover.row(at: 10, in: spans) == "a")
        #expect(MemoryHover.row(at: 40, in: spans) == nil)
        #expect(MemoryHover.row(at: 60, in: spans) == "b")
        #expect(MemoryHover.row(at: nil, in: spans) == nil)
    }

    @Test func emptyStateUsesTheSpecsWords() throws {
        let m = MemoryListModel(try memory([]), canEdit: true, now: now)
        #expect(m.rows.isEmpty && m.isEmpty)
        #expect(m.emptyText == "Your Ducks will note things worth remembering here, like how to run the app or what you prefer. You can add your own too.")
        #expect(m.title == "What your Ducks remember")
        #expect(m.intro(pond: "heresay") == "Ducks read this before they start work in heresay. Grouped by topic; edit any line in place.")
        #expect(MemoryListModel(try memory([]), canEdit: false, now: now).intro(pond: "heresay").hasSuffix("only the Owner can change it."))
        #expect(m.addPlaceholder == "Add something your Ducks should remember")
    }

    @Test func aMemberReadsOnlyAndIsToldWhy() throws {
        let owner = MemoryListModel(try sample(), canEdit: true, now: now)
        let member = MemoryListModel(try sample(), canEdit: false, now: now)
        #expect(owner.showsAdd && owner.rows.allSatisfy(\.editable) && owner.readOnlyNote == nil)
        #expect(!member.showsAdd && member.rows.allSatisfy { !$0.editable })
        #expect(member.readOnlyNote == "Only the Owner can change Memory.")
        // A Member also has no empty-state invitation to add.
        #expect(MemoryListModel(try memory([]), canEdit: false, now: now).emptyText.contains("Your Ducks will note"))
    }

    @Test func theCanVerdictComesFromTheDaemon() {
        #expect(!PondCan().allows(.editMemory))
        #expect(PondCan(PondVerdicts(map: ["edit-memory": .allowed])).allows(.editMemory))
        #expect(!PondCan(PondVerdicts(map: ["edit-memory": .refused("Only the Owner can do that.")])).allows(.editMemory))
    }

    @Test func decodesLeniently() throws {
        let m = try JSONDecoder().decode(NativeMemory.self, from: Data(#"{"entries":[{"nope":1},{"id":"a","text":"t","by":{"kind":"odd"}}]}"#.utf8))
        #expect(m.entries.map(\.id) == ["a"] && m.entries[0].by.kind == .duck && m.maxEntries == 40 && m.maxChars == 6000)
        #expect(try JSONDecoder().decode(NativeMemory.self, from: Data("{}".utf8)).entries.isEmpty)
    }
}

@Suite struct MemoryTopicTests {
    private func grouped(_ extra: [String] = []) throws -> MemoryListModel {
        MemoryListModel(try memory([
            entry("a", "npm run dev", by: "duck", name: "Kiwi", created: 2 * 86_400, topic: "run", isNew: false),
            entry("b", "Newest first", by: "person", created: 100, topic: "preferences"),
            entry("c", "Mind 429", by: "duck", name: "Kiwi", created: 3600, topic: "watch", isNew: true),
            entry("d", "Never sparse clone", by: "duck", name: "Roti", created: 7200, topic: "watch", isNew: true),
            entry("e", "Older run note", by: "duck", name: "Roti", created: 5 * 86_400, topic: "run", isNew: false),
        ] + extra, topics: topicsJSON), canEdit: true, now: now)
    }

    @Test func groupsUnderTheDaemonsTopicsInItsOrderNewestFirstInside() throws {
        let sections = try grouped().sections(matching: .init())
        #expect(sections.map(\.title) == ["How to run it", "Your preferences", "Watch out for"])
        #expect(sections.map(\.count) == [2, 1, 2])
        #expect(sections[0].rows.map(\.id) == ["a", "e"])
        #expect(sections[2].rows.map(\.id) == ["c", "d"])
        #expect(sections.map(\.newCount) == [0, 0, 2])
    }

    @Test func aTopicTheMacDoesNotKnowFallsIntoOtherNeverDropped() throws {
        let m = try grouped([entry("z", "strange", by: "duck", name: "Kiwi", created: 5, topic: "from-the-future")])
        let sections = m.sections(matching: .init())
        #expect(sections.last?.id == "other" && sections.last?.rows.map(\.id) == ["z"])
    }

    @Test func aHostWithoutTopicsGetsOnePlainList() throws {
        let m = MemoryListModel(try memory([entry("a", "t", by: "duck", name: "Kiwi", created: 5)]), canEdit: true, now: now)
        let sections = m.sections(matching: .init())
        #expect(sections.count == 1 && !sections[0].showsHeader && sections[0].rows.map(\.id) == ["a"])
    }

    @Test func searchAndChipsWorkAcrossGroupsAndDropEmptyOnes() throws {
        let m = try grouped()
        #expect(m.sections(matching: .init(query: "run")).map(\.id) == ["run"])
        #expect(m.sections(matching: .init(who: .you)).map(\.id) == ["preferences"])
        #expect(m.sections(matching: .init(who: .ducks)).map(\.id) == ["run", "watch"])
        #expect(m.sections(matching: .init(who: .ducks)).flatMap(\.rows).allSatisfy { $0.author != .you })
        #expect(MemoryListModel.chips.map(MemoryListModel.label) == ["Everyone", "You", "Ducks"])
        #expect(m.sections(matching: .init(query: "zzz")).isEmpty)
    }

    @Test func aLongOtherFoldsToOneLineUntilShownOrSearched() throws {
        let many = (0..<8).map { entry("o\($0)", "other \($0)", by: "duck", name: "Kiwi", created: TimeInterval(10 + $0), topic: "other") }
        let m = try grouped(many)
        let folded = m.sections(matching: .init()).last!
        #expect(folded.id == "other" && folded.count == 8 && folded.rows.isEmpty && folded.collapsedNote == "8 more notes")
        let open = m.sections(matching: .init(), showAllOther: true).last!
        #expect(open.rows.count == 8 && open.collapsedNote == nil)
        let searched = m.sections(matching: .init(query: "other")).last!
        #expect(searched.rows.count == 8 && searched.collapsedNote == nil)
        // A short Other is never folded.
        let few = try grouped([entry("o", "x", by: "duck", name: "Kiwi", created: 9, topic: "other")]).sections(matching: .init()).last!
        #expect(few.rows.count == 1 && few.collapsedNote == nil)
    }

    @Test func theRightHandSideOfARowIsTheShortAgeThenTheTaskOrTheUses() throws {
        let m = MemoryListModel(try memory([
            entry("a", "t", by: "duck", name: "Kiwi", task: "Relay deploy", created: 3 * 3600, count: 4, topic: "watch"),
            entry("b", "t", by: "duck", name: "Roti", created: 5 * 3600, count: 3, topic: "watch"),
            entry("c", "t", by: "person", created: 2 * 86_400, count: 2, topic: "watch"),
            entry("d", "t", by: "duck", name: "Roti", created: 40, topic: "watch"),
            entry("e", "t", by: "duck", name: "Roti", created: 20 * 86_400),
        ]), canEdit: true, now: now)
        let byId = Dictionary(uniqueKeysWithValues: m.rows.map { ($0.id, $0) })
        #expect(byId["a"]?.shortWhen == "3h" && byId["a"]?.detail == "while doing \u{2018}Relay deploy\u{2019}")
        #expect(byId["b"]?.detail == "used 3\u{00D7}")
        #expect(byId["c"]?.shortWhen == "2d" && byId["c"]?.detail == "used 2\u{00D7}")
        #expect(byId["d"]?.shortWhen == "now" && byId["d"]?.detail == nil)
        #expect(byId["e"]?.shortWhen == "2w")
    }

    @Test func newNotesCountForTheHeaderAndAreTheDaemonsCall() throws {
        let m = try grouped()
        #expect(m.rows.filter(\.isNew).map(\.id).sorted() == ["c", "d"])
        #expect(m.summary == "5 notes \u{00B7} 2 new since you looked")
        #expect(MemoryListModel(try memory([entry("a", "t", by: "duck", name: "Kiwi", created: 5)]), canEdit: true, now: now).summary == "1 note")
    }

    @Test func requestShapesCarryTheTopic() async throws {
        let one = #"{"entry":{"id":"e1","text":"t","by":{"kind":"person","name":"Me"},"createdAt":1,"lastUsedAt":1,"pinned":true,"topic":"watch"}}"#
        let move = Tape(one)
        let moved = try await client(move).moveMemory(projectId: "p1", entryId: "e1", topic: "watch")
        #expect(move.requests.last?.method == "PATCH" && move.requests.last?.url.path == "/native/projects/p1/memory/e1")
        #expect(body(move.requests.last) == #"{"topic":"watch"}"# && moved.topic == "watch")
        let add = Tape(one)
        _ = try await client(add).addMemoryToTopic(projectId: "p1", text: "Use pnpm", topic: "run")
        #expect(add.requests.last?.method == "POST" && body(add.requests.last) == #"{"text":"Use pnpm","topic":"run"}"#)
    }

    @Test func decodesTheTopicsAndStaysLenientWithoutThem() throws {
        let m = try memory([entry("a", "t", by: "duck", name: "K", created: 5, topic: "run", isNew: true)], topics: topicsJSON)
        #expect(m.topics.map(\.id) == ["run", "preferences", "watch", "people", "other"])
        #expect(m.entries[0].topic == "run" && m.entries[0].isNew)
        let old = try memory([entry("a", "t", by: "duck", name: "K", created: 5)])
        #expect(old.topics.isEmpty && old.entries[0].topic == "other" && !old.entries[0].isNew)
    }

    @Test @MainActor func sessionMovesAndAddsUnderATopicAndKeepsTheBlueDotsWhileOpen() async throws {
        let host = FakeMemoryHost(try memory([
            entry("a", "text", by: "duck", name: "Kiwi", created: 5, topic: "other", isNew: true),
        ], topics: topicsJSON))
        let s = MemorySession(host: host, projectId: "p1", canEdit: true)
        await s.open()
        // The daemon's marker has moved: a reload no longer says new, the open Memory still does.
        host.stored.entries[0].isNew = false
        await s.reload()
        #expect(s.model().rows[0].isNew)
        await s.move("a", to: "watch")
        #expect(host.calls.last == "move:a:watch" && s.model().rows[0].topic == "watch")
        await s.add("Fresh", topic: "run")
        #expect(host.calls.last == "add:Fresh@run" && s.entries.last?.topic == "run")
        await s.move("a", to: "watch")
        #expect(host.calls.filter { $0.hasPrefix("move") }.count == 1)
        let member = MemorySession(host: host, projectId: "p1", canEdit: false)
        await member.open()
        let before = host.calls.count
        await member.move("a", to: "run")
        #expect(host.calls.count == before)
    }
}

@Suite struct MemoryRequestTests {
    @Test func listAddEditDeleteAndSeenShapes() async throws {
        let list = Tape(#"{"entries":[],"maxEntries":40,"maxChars":6000}"#)
        let one = #"{"entry":{"id":"e1","text":"t","by":{"kind":"person","name":"Me"},"createdAt":1,"lastUsedAt":1,"pinned":true}}"#
        let c = client(list)
        _ = try await c.memory(projectId: "p1")
        #expect(list.requests.last?.method == "GET" && list.requests.last?.url.path == "/native/projects/p1/memory")

        let add = Tape(one)
        let added = try await client(add).addMemory(projectId: "p1", text: "Use pnpm")
        #expect(add.requests.last?.method == "POST" && add.requests.last?.url.path == "/native/projects/p1/memory")
        #expect(body(add.requests.last) == #"{"text":"Use pnpm"}"# && added.id == "e1")

        let edit = Tape(one)
        _ = try await client(edit).editMemory(projectId: "p1", entryId: "e/1", text: "Use npm")
        #expect(edit.requests.last?.method == "PATCH" && edit.requests.last?.url.absoluteString.hasSuffix("/native/projects/p1/memory/e%2F1") == true)
        #expect(body(edit.requests.last) == #"{"text":"Use npm"}"#)

        let del = Tape(#"{"ok":true}"#)
        try await client(del).deleteMemory(projectId: "p1", entryId: "e1")
        #expect(del.requests.last?.method == "DELETE" && del.requests.last?.url.path == "/native/projects/p1/memory/e1")
        #expect(body(del.requests.last) == "-")

        let seen = Tape(#"{"ok":true}"#)
        try await client(seen).markMemorySeen(projectId: "p1")
        #expect(seen.requests.last?.method == "POST" && seen.requests.last?.url.path == "/native/projects/p1/memory/seen")
    }
}

/// A recording stand-in for the host.
private final class FakeMemoryHost: MemoryHost, @unchecked Sendable {
    var calls: [String] = []
    var stored: NativeMemory
    var failNext: String?
    init(_ m: NativeMemory) { stored = m }
    func memory(projectId: String) async throws -> NativeMemory { calls.append("list"); return stored }
    func addMemory(projectId: String, text: String) async throws -> NativeMemory.Entry {
        calls.append("add:\(text)")
        if let f = failNext { failNext = nil; throw NativeHostError.http(400, f) }
        let e = NativeMemory.Entry(id: "n\(stored.entries.count)", text: text, by: .init(kind: .person, name: "Me"), createdAt: now, lastUsedAt: now, pinned: true)
        stored.entries.append(e)
        return e
    }
    func editMemory(projectId: String, entryId: String, text: String) async throws -> NativeMemory.Entry {
        calls.append("edit:\(entryId):\(text)")
        let i = stored.entries.firstIndex { $0.id == entryId }!
        stored.entries[i].text = text
        return stored.entries[i]
    }
    func addMemoryToTopic(projectId: String, text: String, topic: String) async throws -> NativeMemory.Entry {
        calls.append("add:\(text)@\(topic)")
        let e = NativeMemory.Entry(id: "n\(stored.entries.count)", text: text, by: .init(kind: .person, name: "Me"), createdAt: now, lastUsedAt: now, pinned: true, topic: topic)
        stored.entries.append(e)
        return e
    }
    func moveMemory(projectId: String, entryId: String, topic: String) async throws -> NativeMemory.Entry {
        calls.append("move:\(entryId):\(topic)")
        let i = stored.entries.firstIndex { $0.id == entryId }!
        stored.entries[i].topic = topic
        return stored.entries[i]
    }
    func deleteMemory(projectId: String, entryId: String) async throws {
        calls.append("delete:\(entryId)")
        stored.entries.removeAll { $0.id == entryId }
    }
    func markMemorySeen(projectId: String) async throws { calls.append("seen") }
}

@Suite @MainActor struct MemorySessionTests {
    private func start(canEdit: Bool = true, rows: [String] = []) throws -> (MemorySession, FakeMemoryHost) {
        let host = FakeMemoryHost(try memory(rows))
        return (MemorySession(host: host, projectId: "p1", canEdit: canEdit), host)
    }

    @Test func openingReadsTheListAndMarksItSeenOnce() async throws {
        let (s, host) = try start(rows: [entry("a", "t", by: "duck", name: "Kiwi", created: 5)])
        await s.open()
        await s.open()
        #expect(host.calls == ["list", "seen", "list"])
        #expect(s.entries.map(\.id) == ["a"])
    }

    @Test func addEditAndDeleteSaveAtOnceAndKeepTheListInStep() async throws {
        let (s, host) = try start(rows: [entry("a", "old", by: "person", created: 5)])
        await s.open()
        await s.add("  Use pnpm  ")
        #expect(host.calls.last == "add:Use pnpm" && s.entries.map(\.text).contains("Use pnpm"))
        await s.edit("a", to: "new")
        #expect(host.calls.last == "edit:a:new" && s.entries.first { $0.id == "a" }?.text == "new")
        await s.delete("a")
        #expect(host.calls.last == "delete:a" && !s.entries.contains { $0.id == "a" })
    }

    @Test func blankAndUnchangedTextSendsNothing() async throws {
        let (s, host) = try start(rows: [entry("a", "same", by: "person", created: 5)])
        await s.open()
        let before = host.calls.count
        await s.add("   ")
        await s.edit("a", to: "same")
        await s.edit("a", to: "  ")
        #expect(host.calls.count == before)
    }

    @Test func aMemberCannotChangeAnything() async throws {
        let (s, host) = try start(canEdit: false, rows: [entry("a", "t", by: "person", created: 5)])
        await s.open()
        await s.add("x"); await s.edit("a", to: "y"); await s.delete("a")
        #expect(host.calls == ["list", "seen"] && s.entries.map(\.text) == ["t"])
    }

    @Test func deleteCanBeUndoneByAddingTheTextBack() async throws {
        let (s, host) = try start(rows: [entry("a", "keep me", by: "person", created: 5)])
        await s.open()
        await s.delete("a")
        #expect(s.undoable == "keep me")
        await s.undoDelete()
        #expect(host.calls.last == "add:keep me@other" && s.undoable == nil && s.entries.map(\.text) == ["keep me"])
    }

    @Test func aRefusalShowsTheHostsSentence() async throws {
        let (s, host) = try start()
        await s.open()
        host.failNext = "Memory is full. Remove an entry first."
        await s.add("x")
        #expect(s.problem == "Memory is full. Remove an entry first.")
        await s.add("y")
        #expect(s.problem == nil)
    }
}

@Suite struct MemoryDotTests {
    @Test func stateCarriesUnseenPerPondAndToleratesAbsence() throws {
        let s = try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[],"others":[],"pondMemory":{"p1":{"unseen":2},"p2":{"unseen":0},"p3":"bad","p4":{"nope":1}}}"#.utf8))
        #expect(s.pondMemory == ["p1": 2, "p2": 0])
        #expect(try JSONDecoder().decode(DaemonState.self, from: Data(#"{"active":[],"others":[]}"#.utf8)).pondMemory.isEmpty)
    }

    @Test func theDotShowsOnlyForUnseenEntriesAndNeverWhileMemoryIsOpen() {
        #expect(MemoryDot.shows(unseen: 2, open: false))
        #expect(!MemoryDot.shows(unseen: 0, open: false))
        #expect(!MemoryDot.shows(unseen: 2, open: true))
        #expect(!MemoryDot.shows(unseen: nil, open: false))
        #expect(MemoryDot.label(unseen: 2) == "Memory, new entries")
    }

    @Test func theRailToolIsCalledMemory() {
        #expect(RailTool.notebook.title == "Memory")
    }
}
