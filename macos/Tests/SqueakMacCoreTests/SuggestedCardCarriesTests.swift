import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct SuggestedCardCarriesTests {
    private func card(_ json: String) throws -> RoomTaskSuggestionCard {
        try JSONDecoder().decode(RoomTaskSuggestionCard.self, from: Data(json.utf8))
    }

    @Test func carriesTextWordsTheDaemonsFieldsAndNamesTheOwnerYou() throws {
        typealias C = RoomTaskSuggestionCard
        func s(_ count: Int, _ from: [C.Author]) -> C { C(title: "t", carries: .init(count: count, from: from), buttons: [.go]) }
        func a(_ names: [String]) -> [C.Author] { names.map { C.Author(name: $0) } }
        #expect(s(3, [C.Author(name: "Sibhi", kind: "owner"), C.Author(name: "Ravi")]).carriesText == "Carries 3 messages from You and Ravi")
        #expect(s(1, a(["Ravi"])).carriesText == "Carries 1 message from Ravi")
        #expect(s(4, a(["A", "B", "C"])).carriesText == "Carries 4 messages from A, B and C")
        #expect(s(9, a(["A", "B", "C", "D", "E"])).carriesText == "Carries 9 messages from A, B and 3 others")
        #expect(s(2, []).carriesText == "Carries 2 messages")
        #expect(s(0, a(["A"])).carriesText == nil)
        #expect(try card(#"{"title":"t","carries":{"count":1,"from":[]},"goesTo":"Pixel","buttons":["go"]}"#).goesToText == "Goes to: Pixel")
        #expect(try card(#"{"title":"t","carries":{"count":1,"from":[]},"goesTo":null,"buttons":["go"]}"#).goesToText == "Goes to: a new Duck")
    }

    /// The daemon's `suggestionCard` for a Duck named Pixel whose chat is titled differently from the Task.
    private let pixelJSON = #"{"id":"t1","messageId":"m1","text":"raw text","title":"Raw title","state":"waiting","proposed":true,"suggestion":{"sessionId":"s1","title":"icon chat","reason":"r","pitch":"did x"},"suggestionCard":{"version":4,"title":"Fix the login","carries":{"count":2,"from":[{"name":"Sibhi","kind":"owner"},{"name":"Ravi","kind":"person"}]},"goesTo":"Pixel","buttons":["go","newDuck","drop"]}}"#

    @Test func theCardDrawsTheDaemonsFieldsExactly() throws {
        let t = try JSONDecoder().decode(RoomTask.self, from: Data(pixelJSON.utf8))
        let c = try #require(RoomTasks.card(for: t, among: [t]))
        let s = try #require(c.suggestion)
        #expect(s.version == 4)
        #expect(c.title == "Fix the login", "the daemon's projection title, not the Task's own text")
        #expect(s.carriesText == "Carries 2 messages from You and Ravi")
        #expect(s.goesToText == "Goes to: Pixel", "the Duck's name from the daemon, not the chat title icon chat")
        #expect(c.actions == [.go(sessionId: "s1", name: "Pixel"), .newDuck, .drop])
    }

    @Test func theButtonsAreTheOnesTheDaemonListsAndAMemberSeesNoOwnerButtons() throws {
        let noDuck = #"{"id":"t1","messageId":"m1","state":"waiting","proposed":true,"suggestionCard":{"title":"x","carries":{"count":1,"from":[]},"goesTo":null,"buttons":["go","drop"]}}"#
        let t = try JSONDecoder().decode(RoomTask.self, from: Data(noDuck.utf8))
        #expect(try #require(RoomTasks.card(for: t, among: [t])).actions == [.go(sessionId: nil, name: nil), .drop])
        // The daemon omits New Duck although a Duck is suggested: only the daemon's list counts.
        var d = try JSONDecoder().decode(RoomTask.self, from: Data(pixelJSON.utf8))
        d.suggestionCard?.buttons = [.go, .drop]
        #expect(try #require(RoomTasks.card(for: d, among: [d])).actions == [.go(sessionId: "s1", name: "Pixel"), .drop])
        let member = try JSONDecoder().decode(RoomTask.self, from: Data(pixelJSON.utf8))
        let m = try #require(RoomTasks.card(for: member, among: [member], memberView: true))
        #expect(!m.actions.contains(.newDuck) && !m.actions.contains(where: { if case .go = $0 { true } else { false } }))
    }

    @Test func aDaemonWithNoProjectionLeavesAPlainSuggestedCardAndOtherTasksHaveNone() throws {
        let old = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t2","messageId":"m","title":"T","state":"waiting","proposed":true,"suggestion":{"sessionId":"s1","title":"Pixel"},"carries":{"count":2,"from":[]}}"#.utf8))
        let c = try #require(RoomTasks.card(for: old, among: [old]))
        #expect(c.suggestion == nil, "nothing is derived from the old raw fields")
        #expect(c.actions == [.go(sessionId: "s1", name: nil), .drop])
        var taken = try JSONDecoder().decode(RoomTask.self, from: Data(pixelJSON.utf8))
        taken.proposed = false
        #expect(try #require(RoomTasks.card(for: taken, among: [taken])).suggestion == nil)
    }

    @Test func noMacCodeComputesCarriesOrGoesTo() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources")
        let walker = try #require(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
        let banned = ["goesToLine", "carriesLine", "task.carries", "RoomTaskCarries", "suggestionTitle:"]
        var hits: [String] = []
        for case let url as URL in walker where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for b in banned where text.contains(b) { hits.append("\(url.lastPathComponent): \(b)") }
        }
        #expect(hits.isEmpty, "Mac code derives a Suggested card field: \(hits)")
    }

    // MARK: One Suggested card

    private func feedRows(_ json: String) throws -> (card: RoomTaskCard, rows: [RoomSystemLine]) {
        let t = try JSONDecoder().decode(RoomTask.self, from: Data(json.utf8))
        var f = RoomFeed()
        f.upsert(job: t)
        let items = RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 1_780_000_100), calendar: Calendar(identifier: .gregorian))
        let lines = items.compactMap { item -> RoomSystemLine? in if case .system(let s) = item { s } else { nil } }
        let offers = items.flatMap { item -> [RoomPart] in
            if case .group(let g) = item { return g.messages.flatMap(\.parts) }
            return []
        }.filter { if case .offer = $0 { true } else { false } }
        #expect(offers.isEmpty, "a Suggested Task has no separate offer message")
        return (try #require(lines.compactMap(\.task).first), lines)
    }

    @Test func aSuggestedTaskWithNoDuckIsOneCardWithGoAndDropOnly() throws {
        let (card, rows) = try feedRows(#"{"id":"t1","messageId":"m1","text":"x","title":"Create a second text file","state":"waiting","proposed":true,"suggestionCard":{"title":"Create a second text file","carries":{"count":1,"from":[{"name":"Sibhi","kind":"owner"}]},"goesTo":null,"buttons":["go","drop"]},"routing":{"kind":"hatch","reason":"not sure who fits"}}"#)
        #expect(rows.count == 1 && rows[0].buttons.isEmpty, "no separate No-duck-fits row")
        #expect(card.actions == [.go(sessionId: nil, name: nil), .drop])
        #expect(card.suggestion?.goesToText == "Goes to: a new Duck")
        #expect(card.routing?.text == "not sure who fits")
        #expect(!(card.routing?.text.contains("new duck") ?? false))
    }

    @Test func aSuggestedTaskWithADuckHasGoNewDuckAndDropOnTheCard() throws {
        let (card, rows) = try feedRows(#"{"id":"t1","messageId":"m1","text":"x","state":"waiting","proposed":true,"suggestion":{"sessionId":"s1","title":"Pixel","reason":"r","pitch":"did x"},"suggestionCard":{"title":"T","carries":{"count":1,"from":[]},"goesTo":"Pixel","buttons":["go","newDuck","drop"]},"routing":{"kind":"duck","name":"Pixel","duckId":"d1","reason":"related to icon work"}}"#)
        #expect(rows.count == 1 && rows[0].buttons.isEmpty)
        #expect(card.actions == [.go(sessionId: "s1", name: "Pixel"), .newDuck, .drop])
        #expect(card.suggestion?.goesToText == "Goes to: Pixel")
        #expect(card.routing?.text == "related to icon work")
    }

    @Test func aPressedGoClearsTheButtonsAndSaysSo() throws {
        let t = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t1","messageId":"m1","text":"x","state":"waiting","proposed":true}"#.utf8))
        let c = try #require(RoomTasks.card(for: t, among: [t], local: RoomTaskLocal(pending: .newThread)))
        #expect(c.actions.isEmpty && c.pendingNote == "Starting a new duck\u{2026}")
        let m = try #require(RoomTasks.card(for: t, among: [t], memberView: true))
        #expect(m.actions == [.drop] || m.actions.isEmpty, "a Member never sees Go")
        #expect(!m.actions.contains(.newDuck))
    }

    @Test func theOwnerHasOneTintInTheRoomAndTheDuckThreadPanel() {
        let me = FlockMember(id: "m-owner", name: "Sibhi", you: true)
        let room = RoomPersonLook.of(.me, members: [me])
        #expect(RoomPersonLook.of(panelWho: .me, name: "You", members: [me]) == room)
        #expect(room.tintId == "m-owner")
        let other = FlockMember(id: "m-ravi", name: "Ravi")
        #expect(RoomPersonLook.of(panelWho: .person, name: "Ravi", members: [me, other]) == RoomPersonLook.of(.person("Ravi"), members: [me, other]))
    }
}
