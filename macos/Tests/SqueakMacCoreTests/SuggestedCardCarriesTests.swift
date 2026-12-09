import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct SuggestedCardCarriesTests {
    @Test func carriesLineWordsAndYou() {
        typealias C = RoomTaskCarries
        func a(_ names: [String]) -> [C.Author] { names.map { C.Author(name: $0) } }
        #expect(RoomTasks.carriesLine(C(count: 3, from: [C.Author(name: "Sibhi", isOwner: true), C.Author(name: "Ravi")])) == "Carries 3 messages from You and Ravi")
        #expect(RoomTasks.carriesLine(C(count: 1, from: a(["Ravi"]))) == "Carries 1 message from Ravi")
        #expect(RoomTasks.carriesLine(C(count: 4, from: a(["A", "B", "C"]))) == "Carries 4 messages from A, B and C")
        #expect(RoomTasks.carriesLine(C(count: 9, from: a(["A", "B", "C", "D", "E"]))) == "Carries 9 messages from A, B and 3 others")
        #expect(RoomTasks.carriesLine(C(count: 2, from: [])) == "Carries 2 messages")
        #expect(RoomTasks.carriesLine(C(count: 0, from: a(["A"]))) == nil)
        #expect(RoomTasks.carriesLine(nil) == nil)
        #expect(RoomTasks.goesToLine(suggestionTitle: "Pixel") == "Goes to: Pixel")
        #expect(RoomTasks.goesToLine(suggestionTitle: nil) == "Goes to: a new Duck")
    }

    @Test func decodesAdditivelyAndFillsTheSuggestedCardOnly() throws {
        let json = #"{"id":"t1","messageId":"m1","text":"x","state":"waiting","proposed":true,"suggestionVersion":2,"carries":{"count":2,"from":[{"name":"Sibhi","kind":"owner"},{"name":"Ravi","kind":"person"}]},"suggestion":{"sessionId":"s1","title":"Pixel"}}"#
        let t = try JSONDecoder().decode(RoomTask.self, from: Data(json.utf8))
        #expect(t.suggestionVersion == 2)
        #expect(t.carries == RoomTaskCarries(count: 2, from: [.init(name: "Sibhi", isOwner: true), .init(name: "Ravi")]))
        let card = try #require(RoomTasks.card(for: t, among: [t]))
        #expect(card.carries?.count == 2)
        #expect(card.goesTo == "Goes to: Pixel")
        let legacy = try JSONDecoder().decode(RoomTaskCarries.self, from: Data(#"{"count":2,"from":["Sibhi","Ravi"]}"#.utf8))
        #expect(RoomTasks.carriesLine(legacy) == "Carries 2 messages from Sibhi and Ravi")
        let old = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"t2","messageId":"m","state":"waiting","proposed":true}"#.utf8))
        #expect(old.carries == nil && old.suggestionVersion == nil)
        #expect(RoomTasks.card(for: old, among: [old])?.goesTo == "Goes to: a new Duck")
        var taken = t
        taken.proposed = false
        let c2 = try #require(RoomTasks.card(for: taken, among: [taken]))
        #expect(c2.carries == nil && c2.goesTo == nil)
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
        let (card, rows) = try feedRows(#"{"id":"t1","messageId":"m1","text":"x","title":"Create a second text file","state":"waiting","proposed":true,"carries":{"count":1,"from":[{"name":"Sibhi","kind":"owner"}]},"routing":{"kind":"hatch","reason":"not sure who fits"}}"#)
        #expect(rows.count == 1 && rows[0].buttons.isEmpty, "no separate No-duck-fits row")
        #expect(card.actions == [.go(sessionId: nil, name: nil), .drop])
        #expect(card.goesTo == "Goes to: a new Duck")
        #expect(card.routing?.text == "not sure who fits")
        #expect(!(card.routing?.text.contains("new duck") ?? false))
    }

    @Test func aSuggestedTaskWithADuckHasGoNewDuckAndDropOnTheCard() throws {
        let (card, rows) = try feedRows(#"{"id":"t1","messageId":"m1","text":"x","state":"waiting","proposed":true,"suggestion":{"sessionId":"s1","title":"Pixel","reason":"r","pitch":"did x"},"routing":{"kind":"duck","name":"Pixel","duckId":"d1","reason":"related to icon work"}}"#)
        #expect(rows.count == 1 && rows[0].buttons.isEmpty)
        #expect(card.actions == [.go(sessionId: "s1", name: "Pixel"), .newDuck, .drop])
        #expect(card.goesTo == "Goes to: Pixel")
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
