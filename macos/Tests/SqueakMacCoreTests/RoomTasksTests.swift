import Foundation
import Testing

@testable import SqueakMacCore

@Suite("Room jobs")
struct RoomTasksTests {
    private let greeting = RoomTaskTarget(sessionId: "s1", title: "Greeting Exchange", reason: "worked on the layout builder 10 min ago", state: "idle")
    private func job(_ id: String = "job:1", msg: String = "p1", state: RoomTaskState = .waiting, suggestion: RoomTaskTarget? = nil, claim: RoomTaskClaim? = nil,
                     handed: RoomTaskHandedTo? = nil, outcome: String? = nil, created: Int64 = 1, updated: Int64 = 1, candidates: [RoomTaskTarget] = [], proposed: Bool = false, discussion: [RoomTaskMessage] = [], parent: String? = nil) -> RoomTask {
        RoomTask(id: id, messageId: msg, text: "Fix the resize handles", state: state, proposed: proposed, parentTaskId: parent, discussion: discussion, suggestion: suggestion, candidates: candidates, claim: claim,
                handedTo: handed, result: outcome, createdAt: created, updatedAt: updated)
    }
    private func personPost(_ seq: Int, at: Int64 = 1_780_000_000_000) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, id: "me", name: "Sibhi Full Name"), kind: .message, level: .room, text: "Fix the resize handles", at: at)
    }

    @Test func pageDecodesJobsLeniently() throws {
        let json = """
        {"posts":[],"threads":[],"latestSeq":0,"tasks":[
          {"id":"job:1","messageId":"p1","text":"t","state":"waiting","createdAt":5,"updatedAt":6.0,"suggestion":{"sessionId":"s1","title":"A","reason":"r","state":"working"},"future":1},
          {"id":"job:2","messageId":"p2","state":"teleported"},
          {"messageId":"p3","state":"done"}]}
        """
        let page = try JSONDecoder().decode(RoomPage.self, from: Data(json.utf8))
        #expect(page.tasks?.map(\.id) == ["job:1"])
        #expect(page.tasks?.first?.updatedAt == 6)
        let none = try JSONDecoder().decode(RoomPage.self, from: Data(#"{"posts":[],"threads":[]}"#.utf8))
        #expect(none.tasks == nil)
    }

    @Test func upsertReplacesInPlaceAndIgnoresOlder() {
        var f = RoomFeed()
        f.upsert(job: job("job:a", created: 1)); f.upsert(job: job("job:b", created: 2)); f.upsert(job: job("job:c", created: 1))
        #expect(f.jobs.map(\.id) == ["job:a", "job:c", "job:b"])
        f.upsert(job: job("job:a", state: .working, created: 1, updated: 9))
        f.upsert(job: job("job:a", state: .waiting, created: 1, updated: 3))
        #expect(f.jobs.count == 3)
        #expect(f.jobs.first?.state == .working)
    }

    @Test func optimisticActionsReconcileByJobId() {
        var f = RoomFeed()
        f.upsert(job: job(suggestion: greeting, updated: 1))
        f.beginJob("job:1", action: .go(sessionId: "s1"), title: "Greeting Exchange")
        var line = f.jobLine(forMessage: "p1")
        #expect(line?.kind == .handing && line?.targetTitle == "Greeting Exchange" && line?.buttons.isEmpty == true)
        f.upsert(job: job(state: .working, suggestion: greeting, handed: RoomTaskHandedTo(sessionId: "s1", title: "Greeting Exchange"), updated: 2))
        line = f.jobLine(forMessage: "p1")
        #expect(line?.kind == .running)

        f.upsert(job: job("job:2", msg: "p2", suggestion: greeting, created: 5, updated: 5))
        f.beginJob("job:2", action: .drop)
        #expect(f.jobLine(forMessage: "p2")?.isCollapsed == true)
        f.failJob("job:2", message: "That job was already handed over.")
        let back = f.jobLine(forMessage: "p2")
        #expect(back?.kind == .suggestion && back?.error == "That job was already handed over.")
    }

    @Test func claimCardOnlyWhileAsking() {
        let asking = RoomTaskClaim(sessionId: "s1", title: "Greeting Exchange", eta: "5 min", at: 10, status: .asking)
        var f = RoomFeed()
        f.upsert(job: job(suggestion: nil, claim: asking, updated: 1))
        #expect(f.claims.count == 1)
        #expect(f.claims[0].when == "after this turn, ~5 min")
        f.beginJob("job:1", action: .allow)
        #expect(f.claims.isEmpty)
        f.failJob("job:1", message: "no")
        #expect(f.claims.count == 1)
        f.upsert(job: job(claim: RoomTaskClaim(sessionId: "s1", title: "G", status: .denied), updated: 2))
        #expect(f.claims.isEmpty)
        f.upsert(job: job("job:2", state: .working, claim: asking, created: 2))
        #expect(f.claims.isEmpty)
        #expect(RoomTasks.when(eta: nil) == "after this turn")
    }

    @Test func makeThisAJobOffer() {
        let row = RoomRow(id: "p1", post: personPost(1), pending: false, failed: false)
        #expect(RoomTasks.canMakeTask(row, jobs: []))
        #expect(!RoomTasks.canMakeTask(row, jobs: [job(suggestion: greeting)]))
        #expect(RoomTasks.canMakeTask(row, jobs: [job(state: .dropped)]))
        var pending = row; pending.pending = true
        #expect(!RoomTasks.canMakeTask(pending, jobs: []))
        var failed = RoomFeed()
        failed.failJob("msg:p1", message: "Not now.")
        #expect(failed.jobLine(forMessage: "p1")?.kind == .makeFailed)
    }

    @Test func actionBodiesAreStrict() {
        #expect(RoomTaskAction.go(sessionId: "s1").body == .object(["action": .string("go"), "sessionId": .string("s1")]))
        #expect(RoomTaskAction.go(sessionId: nil).body == .object(["action": .string("go")]))
        #expect(RoomTaskAction.newThread.body == .object(["action": .string("new")]))
        #expect(RoomTasks.refusal(NativeHostError.http(409, "Already handed over.")) == "Already handed over.")
    }

    // MARK: Place

    private func placed(_ place: RoomTaskPlace?, text: String = "Fix the resize handles") -> RoomTask {
        RoomTask(id: "job:1", messageId: "p1", text: text, suggestion: greeting, place: place)
    }
    private func ws(_ id: String, _ branch: String, _ age: TimeInterval?, state: String = "ready", project: String = "p") -> NativeWorkspace {
        var w = NativeWorkspace(id: id, projectId: project, name: id, path: "/" + id, branch: branch, state: state)
        w.createdAt = age.map { Date(timeIntervalSince1970: 1_780_000_000 - $0) }
        return w
    }

    // MARK: Tasks

    private func msg(_ id: String, _ author: String = "Sam", _ text: String = "hi") -> RoomTaskMessage { RoomTaskMessage(id: id, author: author, text: text, at: 1) }

    @Test func aStoppedTaskReadsStoppedByNameWithContinueAndDrop() throws {
        let json = #"{"id":"job:1","messageId":"p1","text":"t","state":"working","stopped":{"by":"Sibhi","at":5},"future":1,"handedTo":{"sessionId":"s1","title":"G"}}"#
        let task = try JSONDecoder().decode(RoomTask.self, from: Data(json.utf8))
        #expect(task.stoppedBy == "Sibhi")
        let card = try #require(RoomTasks.card(for: task, among: [task]))
        #expect(card.status == "Stopped by Sibhi")
        #expect(card.actions == [.continue, .drop])
        #expect(RoomTaskAction.continueTask.body == .object(["action": .string("continue")]))
        // A Task with no `stopped`: a working Task reads as before; a garbled one is ignored.
        let plain = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"job:2","messageId":"p1","state":"working"}"#.utf8))
        let plainCard = try #require(RoomTasks.card(for: plain, among: [plain]))
        #expect(plainCard.status == "Working" && plainCard.actions == [.pause, .drop])
        let bad = try JSONDecoder().decode(RoomTask.self, from: Data(#"{"id":"job:3","messageId":"p1","state":"working","stopped":{"by":7}}"#.utf8))
        #expect(bad.stoppedBy == nil)
        // A stopped mark means nothing once the Task is no longer working.
        var done = task; done.state = .done
        #expect(RoomTasks.card(for: done, among: [done])?.actions == [])
    }

    @Test func aTaskKnowsItsParentAndDropIsPendingAtOnce() {
        let parent = job("t:p"); var child = job("t:c", parent: "t:p"); child.title = "Dark mode"
        #expect(RoomTasks.card(for: child, among: [parent, child])?.parentTitle == parent.title)
        #expect(RoomTasks.card(for: child, among: [child], local: RoomTaskLocal(pending: .drop)) == nil)
    }

    @Test func trimmingLeavesMessagesOutAndOnlyWhatWasTrimmedIsSent() {
        let t = job("t:1", discussion: [msg("p0"), msg("p5"), msg("p1")])
        var f = RoomFeed()
        f.upsert(job: t)
        let card = RoomTasks.card(for: t, among: [t], excluded: [])!
        #expect(card.discussion.map(\.id) == ["p0", "p5"] && card.discussionSummary == "2 messages")
        #expect(f.includeToSend(taskId: "t:1", action: .go(sessionId: nil)) == nil)
        f.setIncluded("p5", false, task: "t:1")
        #expect(f.includeToSend(taskId: "t:1", action: .newThread) == ["p0", "p1"])
        #expect(f.includeToSend(taskId: "t:1", action: .drop) == nil)
        #expect(RoomTasks.card(for: t, among: [t], excluded: f.taskExcluded["t:1"] ?? [])?.discussionSummary == "1 of 2 messages")
        f.setIncluded("p5", true, task: "t:1")
        #expect(f.includeToSend(taskId: "t:1", action: .go(sessionId: nil)) == nil)
        f.setIncluded("p0", false, task: "t:1")
        // Once the Task is taken up the trim is forgotten.
        f.upsert(job: job("t:1", state: .working, updated: 5))
        #expect(f.taskExcluded["t:1"] == nil)
    }

    @Test func aSuggestionMayBeTakenUpAndADroppedTaskMadeAgain() {
        let row = RoomRow(id: "p1", post: personPost(1), pending: false, failed: false)
        #expect(RoomTasks.canMakeTask(row, jobs: [job(proposed: true)]))
        #expect(!RoomTasks.canMakeTask(row, jobs: [job(state: .working)]))
    }

    private func decoded(_ extra: String, state: String = "working") throws -> RoomTask {
        let json = #"{"id":"job:1","messageId":"p1","text":"Fix it","state":"\#(state)",\#(extra)"createdAt":1,"updatedAt":1}"#
        return try JSONDecoder().decode(RoomTask.self, from: Data(json.utf8))
    }

}
