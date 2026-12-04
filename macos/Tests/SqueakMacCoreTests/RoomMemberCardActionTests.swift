import Foundation
import Testing

@testable import SqueakMacCore

// Room v3 lane H: a work card's decisions and the away digest follow the Owner/Member route switch; a Member's press waits for the
// card's next version.

private func host(_ t: FakeTransport) -> NativeHostClient {
    NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: t, tokenProvider: { "tok" })
}

private let actions: [(RoomTaskAction, String)] = [
    (.answer(requestId: "r1", choice: "Wait", text: nil), #"{"action":"answer","choice":"Wait","requestId":"r1"}"#),
    (.allowRequest(requestId: "r2"), #"{"action":"allow","requestId":"r2"}"#),
    (.denyRequest(requestId: "r2"), #"{"action":"deny","requestId":"r2"}"#),
    (.ship, #"{"action":"ship"}"#),
    (.changes(text: "shorter"), #"{"action":"changes","text":"shorter"}"#),
    (.retry, #"{"action":"retry"}"#),
]

/// The request body without the idempotency key.
private func sentBody(_ r: HTTPRequest) -> NativeJSON? {
    guard let d = r.body, case .object(var o)? = NativeJSON.parse(String(decoding: d, as: UTF8.self)) else { return nil }
    o["key"] = nil
    return .object(o)
}

@Suite("Room card actions: Owner vs Member route")
struct RoomMemberCardActionTests {
    @Test func ownerActionsGoToTheProjectRoute() async throws {
        for (action, expected) in actions {
            let t = FakeTransport()
            await t.json("POST", "/native/projects/p1/room/tasks/t1", status: 202, #"{"id":"q"}"#)
            _ = try? await RoomClient(host: host(t)).decide(project: "p1", jobId: "t1", action: action)
            let r = try #require(await t.requests.last)
            #expect(r.method == "POST" && r.url.path == "/native/projects/p1/room/tasks/t1")
            #expect(sentBody(r) == NativeJSON.parse(expected))
        }
    }

    @Test func memberActionsGoToThePondRouteWithTheSameBody() async throws {
        for (action, expected) in actions {
            let t = FakeTransport()
            await t.json("POST", "/native/ponds/p1/room/tasks/t1", status: 202, #"{"id":"q1","offline":true,"line":"Away"}"#)
            let out = try await RoomClient(host: host(t), member: true).decide(project: "p1", jobId: "t1", action: action)
            let r = try #require(await t.requests.last)
            #expect(r.method == "POST" && r.url.path == "/native/ponds/p1/room/tasks/t1")
            #expect(sentBody(r) == NativeJSON.parse(expected))
            #expect(out == .queued(RoomQueued(id: "q1", offline: true, line: "Away")))
        }
    }

    @Test func awayPathFollowsTheSwitch() async throws {
        let body = #"{"since":0,"items":[]}"#
        let m = FakeTransport()
        await m.json("GET", "/native/ponds/p1/room/away", body)
        _ = try await RoomClient(host: host(m), member: true).away(project: "p1", since: 1234)
        let mr = try #require(await m.requests.last)
        #expect(mr.url.path == "/native/ponds/p1/room/away" && mr.url.query == "since=1234")
        let o = FakeTransport()
        await o.json("GET", "/native/projects/p1/room/away", body)
        _ = try await RoomClient(host: host(o)).away(project: "p1")
        let or = try #require(await o.requests.last)
        #expect(or.url.path == "/native/projects/p1/room/away" && or.url.query == nil)
    }
}

@Suite("Work card: a Member's pending press")
struct MemberPressTests {
    private func card(version: Int = 1) -> WorkCard {
        WorkCard(
            id: "t1", postId: "p1", title: "Fix", askedBy: WorkPerson(kind: .person, id: "o", name: "Sibhi"),
            duck: WorkDuck(duckId: "d", name: "Pip", sessionId: "s"), status: .asking, stepCount: 1, currentStep: nil, startedAt: 1, endedAt: nil,
            moment: .approval(requestId: "r2", text: "Run", command: "ls", answered: nil), decisions: [], outcome: nil, version: version)
    }
    private func task(_ c: WorkCard) -> RoomTask {
        RoomTask(id: "t1", messageId: "p1", text: "Fix", state: .working, createdAt: 1, updatedAt: 1 + Int64(c.version), card: c)
    }
    private let allow = RoomTaskAction.allowRequest(requestId: "r2")
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    private func states(_ p: WorkCardPresentation) -> [WorkCardPresentation.Button.State] {
        guard case .approval(let a)? = p.sections.first else { return [] }
        return a.buttons.map(\.state)
    }

    @Test func staysInFlightUntilTheWaitRunsOut() {
        let p = WorkCardPresentation(card(), local: RoomTaskLocal(pending: allow, sentAt: t0), now: t0.addingTimeInterval(19))
        #expect(states(p) == [.inFlight, .disabled] && p.note == nil)
    }

    @Test func pressableAgainWithAQuietNoteAfterTwentySeconds() {
        let p = WorkCardPresentation(card(), local: RoomTaskLocal(pending: allow, sentAt: t0), now: t0.addingTimeInterval(20))
        #expect(states(p) == [.idle, .idle] && p.note == "Not delivered yet")
    }

    @Test func ownerPressHasNoClockAndNoNote() {
        let p = WorkCardPresentation(card(), local: RoomTaskLocal(pending: allow), now: t0.addingTimeInterval(500))
        #expect(states(p) == [.inFlight, .disabled] && p.note == nil)
    }

    @Test func nextVersionClearsTheWait() {
        var feed = RoomFeed()
        feed.upsert(job: task(card(version: 1)))
        feed.beginJob("t1", action: allow)
        feed.sentToOwner("t1", at: t0)
        #expect(WorkCardPresentation.isPressWaiting(feed.jobLocal["t1"], now: t0.addingTimeInterval(5)))
        feed.upsert(job: task(card(version: 2)))
        #expect(feed.jobLocal["t1"] == nil)
    }

    @Test func expiryOnlyTouchesAStillWaitingPress() {
        var feed = RoomFeed()
        feed.beginJob("t1", action: allow)
        feed.sentToOwner("t1", at: t0)
        feed.expireMemberPress("t1", now: t0.addingTimeInterval(10))
        #expect(feed.jobLocal["t1"]?.pending == allow)
        feed.expireMemberPress("t1", now: t0.addingTimeInterval(21))
        #expect(feed.jobLocal["t1"]?.pending == nil && feed.jobLocal["t1"]?.notDelivered == true)
        let p = WorkCardPresentation(card(), local: feed.jobLocal["t1"], now: t0.addingTimeInterval(22))
        #expect(states(p) == [.idle, .idle] && p.note == "Not delivered yet")
    }
}
