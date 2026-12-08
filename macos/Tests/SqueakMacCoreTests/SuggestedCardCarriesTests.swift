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
}
