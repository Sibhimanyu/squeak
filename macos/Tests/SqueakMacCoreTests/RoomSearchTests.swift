import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RoomSearchTests {
    func msg(_ id: String, _ text: String, by a: RoomMessageAuthor = .me, files: [RoomAttachment] = []) -> RoomMessage {
        RoomMessage(id: id, at: 1, author: a, parts: [.text(text, .normal)], attachments: files)
    }
    func group(_ ms: [RoomMessage], by a: RoomMessageAuthor = .me) -> RoomItem { .group(RoomMessageGroup(author: a, messages: ms)) }
    func task(_ id: String, title: String, result: String? = nil) -> RoomItem {
        var card = RoomTaskCard(taskId: id, title: title, state: .done, stateLabel: "Done", opens: nil, discussion: [], excluded: [], canDrop: false)
        card.result = result
        return .system(RoomSystemLine(id: "task:" + id, at: 1, text: title, jobId: nil, buttons: [], task: card))
    }
    var room: [RoomItem] {
        [
            .day(id: "day", label: "Today"),
            group([msg("m1", "Ship the export button"), msg("m2", "Zoë is on the icon")], by: .person("Anya")),
            task("t1", title: "Fix the login redirect", result: "Redirect now keeps the path"),
            group([msg("m3", "thanks")], by: .duck(nil, sessionId: "s1", fallbackName: "Pixel", agent: nil)),
        ]
    }
    func targets(_ q: String) -> [String] { RoomSearch.matches(in: room, query: q).map(\.target) }

    @Test func searchFindsATaskByItsTitle() {
        let found = RoomSearch.matches(in: room, query: "login")
        #expect(found == [RoomSearchMatch(target: "task:t1", kind: .task)])
    }

    @Test func resultsComeInTheOrderTheRoomIsDrawn() { #expect(targets("t") == ["m1", "m2", "task:t1", "m3"]) }

    @Test func aFileNameIsSearchable() {
        let items = [group([msg("m1", "see attached", files: [RoomAttachment(id: "a", kind: .file, name: "Budget.pdf")])])]
        #expect(RoomSearch.matches(in: items, query: "budget").map(\.target) == ["m1"])
    }

    @Test func aTaskInAFoldedRunIsFoundUnderTheRunsVisibleLine() {
        var latest = RoomSystemLine(id: "a", at: 1, text: "latest", jobId: nil, buttons: [])
        latest.earlier = [RoomSystemLine(id: "old", at: 1, text: "took the icon work", jobId: nil, buttons: [])]
        #expect(RoomSearch.matches(in: [.system(latest)], query: "icon work") == [RoomSearchMatch(target: "a", kind: .line)])
    }

    @Test func steppingWrapsBothWays() {
        let m = RoomSearch.matches(in: room, query: "t")
        #expect(RoomSearch.step(from: nil, in: m, forward: true) == "m1")
        #expect(RoomSearch.step(from: nil, in: m, forward: false) == "m3")
        #expect(RoomSearch.step(from: "m3", in: m, forward: true) == "m1")
        #expect(RoomSearch.step(from: "m1", in: m, forward: false) == "m3")
        #expect(RoomSearch.step(from: "m2", in: m, forward: true) == "task:t1")
        #expect(RoomSearch.step(from: "gone", in: m, forward: true) == "m1")
        #expect(RoomSearch.step(from: "m1", in: [], forward: true) == nil)
    }

    @Test func theActiveMatchSurvivesNewMessagesAndFallsBackToTheFirst() {
        let m = RoomSearch.matches(in: room, query: "t")
        #expect(RoomSearch.reconcile(active: "m2", in: m) == "m2")
        #expect(RoomSearch.reconcile(active: "gone", in: m) == "m1")
        #expect(RoomSearch.reconcile(active: "m2", in: []) == nil)
    }

}

@Suite struct RoomDayLabelTests {
    func cal(_ tz: String) -> Calendar { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: tz)!; return c }
    func ms(_ iso: String) -> Int64 { Int64(ISO8601DateFormatter().date(from: iso)!.timeIntervalSince1970 * 1000) }
    func now(_ iso: String) -> Date { ISO8601DateFormatter().date(from: iso)! }
    let gb = Locale(identifier: "en_GB")

}

@Suite struct RoomChipPlanTests {
    func file(_ name: String, kind: RoomAttachmentKind = .file, url: String = "/a") -> RoomAttachment { RoomAttachment(id: "a", kind: kind, name: name, size: 1500, url: url) }

}
