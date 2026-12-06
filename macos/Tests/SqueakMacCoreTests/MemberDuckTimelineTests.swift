import Foundation
import Testing

@testable import SqueakMacCore

// A Member's read-only copy of an Owner's Duck: the route's answer, paging, the composer's target and what a send does.

private final class Pages: MemberZoomLoading, @unchecked Sendable {
    private let lock = NSLock()
    private var queue: [Result<MemberZoomPage, Error>]
    private(set) var afters: [Int] = []
    init(_ queue: [Result<MemberZoomPage, Error>]) { self.queue = queue }
    func timeline(pond: String, duckId: String, after: Int) async throws -> MemberZoomPage {
        try lock.withLock {
            afters.append(after)
            return try (queue.isEmpty ? .success(MemberZoomPage(threadId: "t1", events: [], lastSeq: after)) : queue.removeFirst()).get()
        }
    }
}

private final class Sent: @unchecked Sendable {
    private let lock = NSLock()
    private(set) var room: [String] = []
    private(set) var direct: [String] = []
    var sender: ZoomComposerSend {
        ZoomComposerSend(
            room: { _, text in self.lock.withLock { self.room.append(text) } },
            direct: { _, thread, text in self.lock.withLock { self.direct.append("\(thread):\(text)") }; return PondSendResult(state: .queued) })
    }
}

private func page(_ events: [ThreadEvent], composer: ZoomComposerWire? = nil, offline: Date? = nil) -> MemberZoomPage {
    MemberZoomPage(
        threadId: "t1", events: events, lastSeq: events.map(\.seq).max() ?? 0, composer: composer, asOf: offline,
        ownerOffline: offline != nil, asOfLine: offline == nil ? nil : "Dana's Mac is offline. Showing the chat as of 10:42.")
}

private func words(_ seq: Int, _ text: String) -> ThreadEvent { ThreadEvent(seq: seq, kind: .agent(text: text)) }

@MainActor
private func timeline(_ pages: Pages, _ sent: Sent = Sent()) -> MemberDuckTimeline {
    MemberDuckTimeline(pond: "pond-a", duckId: "duck-1", duckName: "Pip", loader: pages, sender: sent.sender)
}

@Suite("Member Duck timeline")
struct MemberDuckTimelineTests {
    @Test @MainActor func readsRowsPagesFromTheLastSeqAndIsReadOnly() async {
        let pages = Pages([.success(page([words(1, "On it."), words(2, "Done.")])), .success(page([words(3, "More.")]))])
        let t = timeline(pages)
        await t.refresh()
        #expect(t.readOnly && t.phase == .ready)
        #expect(t.rows.map(\.id) == [1, 2])
        // Everything the page said is read: one ask. The next refresh resumes after seq 2 and adds the newer row.
        #expect(pages.afters == [0])
        #expect(t.asOf == nil && t.asOfLine == nil)
        await t.refresh()
        #expect(pages.afters == [0, 2])
        #expect(t.rows.map(\.id) == [1, 2, 3])
    }

    @Test @MainActor func anOfflineOwnerCarriesTheStampAndItClearsWhenBack() async {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let pages = Pages([.success(page([words(1, "Hi")], offline: at))])
        let t = timeline(pages)
        await t.refresh()
        #expect(t.asOf == at && t.asOfLine == "Dana's Mac is offline. Showing the chat as of 10:42.")
        await t.refresh()
        #expect(t.asOf == nil && t.asOfLine == nil)
        #expect(t.rows.count == 1)
    }

    @Test @MainActor func aDuckThatIsNotSharedSaysSoAndAFailureKeepsWhatWasRead() async {
        let none = timeline(Pages([.failure(NativeHostError.http(404, "no"))]))
        await none.refresh()
        #expect(none.phase == .notShared)
        let t = timeline(Pages([.success(page([words(1, "Hi")])), .failure(NativeHostError.badResponse)]))
        await t.refresh()
        #expect(t.rows.count == 1 && t.phase == .ready)
    }

    @Test func composerDefaultsToTheRoomAndGoesDirectOnlyWhenTheDaemonSays() {
        #expect(ZoomComposerTarget.member(composer: nil, duckName: "Pip", threadId: nil) == .roomMention(duckName: "Pip"))
        let room = ZoomComposerWire(mode: .roomMention, mention: "@Pip", canPost: true, refusal: "Ducks answer in the Room here.")
        #expect(ZoomComposerTarget.member(composer: room, duckName: "x", threadId: "t1") == .roomMention(duckName: "Pip"))
        let direct = ZoomComposerWire(mode: .direct, mention: "@Pip")
        #expect(ZoomComposerTarget.member(composer: direct, duckName: "Pip", threadId: "t1") == .direct(threadId: "t1"))
        // Direct without a thread, or with posting shut, stays in the Room.
        #expect(ZoomComposerTarget.member(composer: direct, duckName: "Pip", threadId: nil) == .roomMention(duckName: "Pip"))
        let shut = ZoomComposerWire(mode: .direct, mention: "@Pip", canPost: false)
        #expect(ZoomComposerTarget.member(composer: shut, duckName: "Pip", threadId: "t1") == .roomMention(duckName: "Pip"))
    }

    @Test func theMentionIsAddedOnce() {
        let t = ZoomComposerTarget.roomMention(duckName: "Pip")
        #expect(t.roomText("use port 4000") == "@Pip use port 4000")
        #expect(t.roomText("@pip use port 4000") == "@pip use port 4000")
        #expect(ZoomComposerTarget.direct(threadId: "t1").roomText("hi") == "hi")
    }

    @Test @MainActor func sendGoesToTheRoomAsAMentionOrDirectToTheThread() async throws {
        let sent = Sent()
        let t = timeline(Pages([.success(page([words(1, "Hi")], composer: ZoomComposerWire(mode: .roomMention, mention: "@Pip")))]), sent)
        await t.refresh()
        try await t.send("  use port 4000 ")
        #expect(sent.room == ["@Pip use port 4000"] && sent.direct.isEmpty)

        let sent2 = Sent()
        let d = timeline(Pages([.success(page([words(1, "Hi")], composer: ZoomComposerWire(mode: .direct, mention: "@Pip")))]), sent2)
        await d.refresh()
        try await d.send("use port 4000")
        #expect(sent2.direct == ["t1:use port 4000"] && sent2.room.isEmpty)
    }

    @Test @MainActor func aViewerSendsNothing() async throws {
        let sent = Sent()
        let t = timeline(Pages([.success(page([words(1, "Hi")], composer: ZoomComposerWire(mode: .roomMention, mention: "@Pip", canPost: false, refusal: "viewers only watch")))]), sent)
        await t.refresh()
        try await t.send("hello")
        #expect(sent.room.isEmpty && sent.direct.isEmpty && t.canPost == false && t.composerRefusal == "viewers only watch")
    }

    @Test func theRouteAnswerDecodes() throws {
        let json = #"{"threadId":"t9","events":[{"seq":1,"at":1800000000000,"type":"agent","text":"On it."},{"bad":true}],"lastSeq":1,"composer":{"mode":"direct","mention":"@Pip","canPost":true},"asOf":1800000000000,"ownerOffline":true,"asOfLine":"x"}"#
        let p = try JSONDecoder().decode(MemberZoomPage.self, from: Data(json.utf8))
        #expect(p.threadId == "t9" && p.events.count == 1 && p.composer?.mode == .direct && p.ownerOffline && p.asOf != nil)
    }

    @Test @MainActor func theAdapterHookReadsLocallyForTheOwnerAndThroughThePondForAMember() {
        let card = WorkCard(
            id: "c1", postId: "p1", title: "Fix", askedBy: WorkPerson(kind: .person, id: "o", name: "Sibhi"),
            duck: WorkDuck(duckId: "duck-1", name: "Pip", sessionId: "s-pip"), status: .working)
        let sent = Sent()
        let own = ZoomSources.zoomSource(for: card, member: false, pond: "p", loader: Pages([]), sender: sent.sender)
        #expect(!own.readOnly)
        let theirs = ZoomSources.zoomSource(for: card, member: true, pond: "p", loader: Pages([]), sender: sent.sender)
        #expect(theirs.readOnly)
        if case .member(let m) = theirs { #expect(m.duckId == "duck-1" && m.duckName == "Pip") }
    }
}
