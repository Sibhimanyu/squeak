import Foundation
import Testing

@testable import SqueakMacCore

// The Task's buttons are the daemon's `actions` (src/native/task-actions.ts): the Mac draws exactly those, in order, with those
// words, and falls back to `LegacyTaskActions` only when the daemon sent none.

private func fixtureTasks() throws -> [RoomTask] {
    let url = try #require(Bundle.module.url(forResource: "work-cards", withExtension: "json", subdirectory: "room-v3"))
    return try JSONDecoder().decode([Failable<RoomTask>].self, from: Data(contentsOf: url)).compactMap(\.value)
}

private func decode(_ json: String) throws -> RoomTask { try JSONDecoder().decode(RoomTask.self, from: Data(json.utf8)) }

private func item(_ id: String, _ label: String, _ order: Int, _ who: TaskActionItem.Who = .anyone) -> TaskActionItem {
    TaskActionItem(id: id, label: label, order: order, who: who)
}

private let card = WorkCard(
    id: "t1", postId: "p1", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
    duck: WorkDuck(duckId: "d", name: "Pip", sessionId: "s"), status: .done,
    moment: .result(pr: .init(number: 7, url: "https://x/7", state: .open), diffstat: nil, tests: nil, release: nil, summary: nil, shipped: nil))

private func buttons(_ c: WorkCard, memberView: Bool = false) -> [WorkCardPresentation.Button] {
    for s in WorkCardPresentation(c, memberView: memberView).sections {
        if case .result(let r) = s { return r.buttons }
        if case .failure(let f) = s { return f.buttons }
    }
    return []
}

@Suite("Task actions: the daemon's list")
struct TaskActionsTests {
    @Test func decodesTheListOnTheItemAndItsCard() throws {
        let t = try decode("""
        {"id":"t","messageId":"m","state":"working","actions":[
          {"id":"pause","label":"Hold","order":60,"who":"anyone"},
          {"id":"drop","label":"Drop","order":100,"who":"anyone"},
          {"id":"approve-plan","label":"Approve plan","order":30,"who":"owner"},
          {"id":"x","label":"Bad"}],
         "card":{"id":"t","postId":"m","title":"T","duck":{"duckId":"d","name":"P","sessionId":"s"},"status":"working",
           "actions":[{"id":"retry","label":"Retry","order":90,"who":"anyone"}]}}
        """)
        // A bad entry drops itself only.
        #expect(t.actions?.map(\.id) == ["pause", "drop", "approve-plan"])
        #expect(t.actions?.first?.label == "Hold")
        #expect(t.card?.actions?.map(\.id) == ["retry"])
    }

    @Test func noListDecodesToNil() throws {
        let t = try decode(#"{"id":"t","messageId":"m","state":"working"}"#)
        #expect(t.actions == nil)
        let empty = try decode(#"{"id":"t","messageId":"m","state":"working","actions":[]}"#)
        #expect(empty.actions == [])
    }

    @Test func theTaskCardDrawsExactlyTheListInItsOrderAndWords() throws {
        // Handed in out of order, with a word the Mac never used: the Mac sorts by `order` and draws the daemon's label.
        let t = RoomTask(
            id: "t", messageId: "m", state: .working, actions: [item("drop", "Drop", 100), item("pause", "Hold on", 60), item("go", "Go", 10, .owner)])
        let c = try #require(RoomTasks.card(for: t, among: [t]))
        #expect(c.actions == [.go(sessionId: nil, name: nil), .pause, .drop])
        #expect(c.label(for: .pause) == "Hold on")
        #expect(c.label(for: .drop) == "Drop")
    }

    @Test func aMemberNeverSeesAnOwnerOnlyButton() throws {
        let t = RoomTask(
            id: "t", messageId: "m", state: .working, actions: [item("approve-plan", "Approve plan", 30, .owner), item("pause", "Pause", 60), item("drop", "Drop", 100)])
        #expect(try #require(RoomTasks.card(for: t, among: [t])).actions == [.approvePlan, .pause, .drop])
        #expect(try #require(RoomTasks.card(for: t, among: [t], memberView: true)).actions == [.pause, .drop])
    }

    @Test func anEmptyListDrawsNothingEvenWhereTheOldRulesWouldOfferButtons() throws {
        let t = RoomTask(id: "t", messageId: "m", state: .working, actions: [])
        #expect(try #require(RoomTasks.card(for: t, among: [t])).actions.isEmpty)
    }

    @Test func noListFallsBackToTheLegacyRules() throws {
        let t = RoomTask(id: "t", messageId: "m", state: .working)
        #expect(t.actions == nil)
        #expect(try #require(RoomTasks.card(for: t, among: [t])).actions == [.pause, .drop])
        #expect(LegacyTaskActions.of(task: t).map(\.label) == ["Pause", "Drop"])
    }

    @Test func aPressInFlightHidesTheButtons() throws {
        let t = RoomTask(id: "t", messageId: "m", state: .working, actions: [item("pause", "Pause", 60)])
        var local = RoomTaskLocal()
        local.pending = .pause
        #expect(try #require(RoomTasks.card(for: t, among: [t], local: local)).actions.isEmpty)
    }

    @Test func eachIdMapsToTheRequestItSendsToday() {
        let t = RoomTask(id: "t", messageId: "m")
        #expect(RoomTaskCard.Action(id: "continue", task: t) == .continue)
        #expect(RoomTaskCard.Action(id: "resume", task: t) == .resume)
        #expect(RoomTaskCard.Action(id: "pause", task: t) == .pause)
        #expect(RoomTaskCard.Action(id: "approve-plan", task: t) == .approvePlan)
        #expect(RoomTaskCard.Action(id: "drop", task: t) == .drop)
        #expect(RoomTaskCard.Action(id: "new-duck", task: t) == .newDuck)
        #expect(RoomTaskCard.Action(id: "ship", task: t) == nil)
        #expect(RoomTaskCard.Action(id: "something-new", task: t) == nil)
    }

    @Test func theWorkCardDrawsTheListedButtonsAndEachTapSendsItsRequest() {
        var c = card
        c.actions = [item("ship", "Ship it", 70, .owner), item("changes", "Ask for changes", 80)]
        let b = buttons(c)
        #expect(b.filter { $0.id != "open" }.map(\.title) == ["Ship it", "Ask for changes"])
        #expect(b.first { $0.id == "ship" }?.kind == .act(.ship))
        #expect(b.first { $0.id == "changes" }?.kind == .askChanges)
    }

    @Test func theWorkCardDrawsOnlyWhatTheDaemonListsWithItsWords() {
        var c = card
        c.actions = [item("changes", "Send back", 80)]
        #expect(buttons(c).filter { $0.id != "open" }.map(\.title) == ["Send back"])
        c.actions = []
        #expect(buttons(c).filter { $0.id != "open" }.isEmpty)
    }

    @Test func theWorkCardHidesAnOwnerOnlyShipFromAMember() {
        var c = card
        c.actions = [item("ship", "Ship it", 70, .owner), item("changes", "Ask for changes", 80)]
        #expect(buttons(c, memberView: true).filter { $0.id != "open" }.map(\.title) == ["Ask for changes"])
    }

    @Test func aFailureCardRetriesFromTheList() {
        var c = card
        c.status = .failed
        c.moment = .failure(title: "Publishing", detail: "401", log: nil, retryFrom: nil)
        c.actions = [item("retry", "Retry", 90), item("drop", "Drop", 100)]
        let b = buttons(c)
        #expect(b.first?.title == "Retry" && b.first?.kind == .act(.retry))
        c.actions = []
        #expect(!buttons(c).contains { $0.id == "retry" })
    }

    @Test func noListOnTheWorkCardFallsBackToTheLegacyButtons() {
        #expect(card.actions == nil)
        #expect(buttons(card).filter { $0.id != "open" }.map(\.title) == ["Ship it", "Ask for changes"])
        #expect(buttons(card, memberView: true).filter { $0.id != "open" }.map(\.title) == ["Ask for changes"])
    }

    // The TS fixture (`work-cards.json`, written by the real builder) carries `actions`: the Swift decoder and the legacy rules agree
    // with it, item by item.
    @Test func theFixtureListMatchesTheLegacyRulesAndBothDecode() throws {
        let tasks = try fixtureTasks()
        #expect(tasks.count == 8)
        for t in tasks {
            let daemon = try #require(t.actions, "\(t.id) has no actions")
            #expect(t.card?.actions == daemon)
            #expect(daemon == daemon.sorted { $0.order < $1.order })
            #expect(daemon.map(\.id) == LegacyTaskActions.of(task: t).map(\.id), "\(t.id)")
            #expect(daemon.map(\.label) == LegacyTaskActions.of(task: t).map(\.label), "\(t.id)")
        }
        let byId = Dictionary(uniqueKeysWithValues: tasks.map { ($0.id, $0) })
        #expect(byId["result-merged"]?.actions?.isEmpty == true)
        #expect(byId["waiting"]?.actions?.map(\.id) == ["resume", "drop"])
    }
}
