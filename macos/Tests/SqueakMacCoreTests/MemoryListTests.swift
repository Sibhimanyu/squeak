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

    @Test func aMemberCannotChangeAnything() async throws {
        let (s, host) = try start(canEdit: false, rows: [entry("a", "t", by: "person", created: 5)])
        await s.open()
        await s.add("x"); await s.edit("a", to: "y"); await s.delete("a")
        #expect(host.calls == ["list", "seen"] && s.entries.map(\.text) == ["t"])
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

}
