import Foundation
import Testing

@testable import SqueakMacCore

// Room v3, a split parent's card: `children` and `moment.taskId` decode leniently, the card draws one line per sub-Task, an answer
// or approval goes to the child it belongs to, and a sub-Task that arrives with a card of its own is not drawn twice.

private let utc: Calendar = { var c = Calendar(identifier: .gregorian); c.timeZone = TimeZone(identifier: "UTC")!; return c }()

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

private func task(_ c: WorkCard, createdAt: Int64 = 1_000_000) -> RoomTask {
    RoomTask(id: c.id, messageId: c.postId, text: c.title, state: .working, createdAt: createdAt, updatedAt: createdAt + Int64(c.version), card: c)
}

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

    @Test func childWithoutDuckDecodesShowsAndIsNotZoomable() throws {
        let c = try decode(json(children: #"[{"taskId":"c3","title":"Later","status":"waiting"},{"taskId":"c4","title":"Held","duck":{"duckId":"d","name":"Reed","sessionId":"s"},"status":"working"}]"#))
        #expect(c.children.map(\.taskId) == ["c3", "c4"] && c.children[0].duck == nil)
        let lines = WorkCardPresentation(c).children
        #expect(lines[0].duckName == "Not started" && !lines[0].zoomable && lines[0].sessionId == nil)
        #expect(lines[1].zoomable && lines[1].duckName == "Reed")
        #expect(c.zooming(into: c.children[0]) == nil && c.zooming(into: c.children[1])?.duck.name == "Reed")
    }

    @Test func absentFieldsAreNone() throws {
        let c = try decode(json(status: "asking", moment: #"{"kind":"question","requestId":"r9","text":"Which?","options":["A"]}"#))
        #expect(c.children.isEmpty && c.momentTaskId == nil && c.actTaskId == "t1")
        #expect(try decode(json()).momentTaskId == nil)
        // A bad child is skipped, the rest stay.
        let mixed = try decode(json(children: #"[{"nope":1},{"taskId":"c2","title":"T","duck":{"duckId":"d","name":"Reed","sessionId":"s"},"status":"weird"}]"#))
        #expect(mixed.children.map(\.taskId) == ["c2"] && mixed.children[0].status == .waiting)
    }

    @Test func childLinesFollowTheCardGlyphRule() throws {
        let p = WorkCardPresentation(try decode(json(children: twoChildren)))
        #expect(p.children.map(\.duckName) == ["Moss", "Reed"])
        #expect(p.children[0].mark == .working && p.children[0].mark.animates && p.children[0].detail == "Editing Header.swift")
        #expect(p.children[1].mark == .done && !p.children[1].mark.animates && p.children[1].detail == "PR #9 merged")
        #expect(p.children[0].steps == "4 steps" && p.children[1].steps == "1 step")
        let idle = WorkCardPresentation(parent(children: [child("a", status: .waiting), child("b", status: .asking), child("c", status: .failed)]))
        #expect(idle.children.allSatisfy { !$0.mark.animates } && idle.children.allSatisfy { $0.detail == nil || $0.mark == .failed })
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

    @Test func settledParentFoldsAndShowsTheParentOutcome() {
        let c = parent(status: .done, outcome: "3 PRs merged", children: [child("c1", status: .done), child("c2", status: .done)])
        #expect(WorkCardPresentation.isSettled(c))
        #expect(WorkCardPresentation.foldLine(c) == "Parent \u{00B7} 3 PRs merged")
        // An open child moment keeps the parent open even with an outcome.
        let q = WorkMoment.approval(requestId: "r1", text: "Run?", command: "ls", answered: nil)
        #expect(!WorkCardPresentation.isSettled(parent(status: .asking, moment: q, momentTaskId: "c1", outcome: "x", children: [child("c1", status: .asking)])))
        // Not settled while no outcome yet.
        #expect(!WorkCardPresentation.isSettled(parent(status: .working, children: [child("c1", status: .done)])))
    }

    @Test func childOwnCardIsNotDrawnTwice() {
        let kids = [child("c1"), child("c2")]
        let own = parent("c1")
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: [], latestSeq: 0, threads: [], turns: [], tasks: [task(parent(children: kids)), task(own)]))
        let ids = RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 2_000), calendar: utc, owner: "Sibhi").map(\.id)
        #expect(ids.contains("w:t1") && !ids.contains("w:c1"))
        // Alone (no parent lists it) it is an ordinary card.
        var g = RoomFeed()
        g.apply(page: RoomPage(posts: [], latestSeq: 0, threads: [], turns: [], tasks: [task(own)]))
        #expect(RoomMessages.build(feed: g, now: Date(timeIntervalSince1970: 2_000), calendar: utc, owner: "Sibhi").map(\.id).contains("w:c1"))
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
