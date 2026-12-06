import Foundation
import Testing

@testable import SqueakMacCore

// A Duck opens one way, through `DuckOpener`: a click inside the Room, or Reply, opens a thread; every other click opens the Duck's
// tab. These tests drive its one verb with a fake host that records every effect in order.

private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

/// Time the test moves: a sleeper waits until `fire()` (the timeout) or until its task is cancelled.
private final class TimeoutClock: BrokerClock, @unchecked Sendable {
    private let lock = NSLock()
    private var sleepers: [UUID: CheckedContinuation<Void, Error>] = [:]

    var sleeperCount: Int { lock.withLock { sleepers.count } }
    func now() -> Date { Date(timeIntervalSince1970: 1_800_000_000) }

    func sleep(for duration: Duration) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                let cancelled = lock.withLock { () -> Bool in sleepers[id] = cont; return Task.isCancelled }
                if cancelled { end(id, with: CancellationError()) }
            }
        } onCancel: { end(id, with: CancellationError()) }
    }

    /// The timeout arrives.
    func fire() {
        let all = lock.withLock { () -> [CheckedContinuation<Void, Error>] in defer { sleepers = [:] }; return Array(sleepers.values) }
        for c in all { c.resume() }
    }

    private func end(_ id: UUID, with error: Error) {
        lock.withLock { sleepers.removeValue(forKey: id) }?.resume(throwing: error)
    }
}


@MainActor
private final class FakeDuckOpenHost: DuckOpenHost {
    /// Every effect, in order. Facts (reads) are not recorded.
    var calls: [String] = []
    var notes: [String] = []
    var threads: [RoomThreadTarget] = []
    var facts: [SessionKey: DuckOpenInputs] = [:]

    func duckOpenInputs(for key: SessionKey) -> DuckOpenInputs? { facts[key] }
    func showPlainChat(_ key: SessionKey) { calls.append("plainChat:\(key.hostSessionId)") }
    func rememberWorkspace(_ key: SessionKey) { calls.append("remember") }
    func markDuckOpen(_ key: SessionKey) { calls.append("markOpen") }
    func openTab(_ key: SessionKey, pond: String) { calls.append("tab:\(pond):\(key.hostSessionId)") }
    func openThread(_ target: RoomThreadTarget) { calls.append("thread:\(target.pondKey):\(target.sessionId)"); threads.append(target) }
    func note(_ words: String) { calls.append("note"); notes.append(words) }
    func log(_ line: String, error: Bool) {}
}

@MainActor
private struct Rig {
    let host = FakeDuckOpenHost()
    let opener: DuckOpener

    init() { opener = DuckOpener(host: host) }

    /// Pip: a Duck of Pond `b` (Closed or not).
    func pip(pond: String = "b", closed: Bool = false) -> SessionKey {
        let k = key("s-pip")
        host.facts[k] = DuckOpenInputs(sessionId: "s-pip", duckName: "Pip", duckPond: pond, pondIsNative: true, chatOnThisMac: true, isClosed: closed)
        return k
    }
}

@Suite("Open a Duck: the routing decision")
struct DuckOpenTargetTests {
    @Test func theRoomAndReplyOpenAThreadEverywhereElseOpensTheTab() {
        let table: [(DuckOpenOrigin, DuckOpenTarget)] = [
            (.room, .thread(quotePostId: nil)),
            (.reply(quotePostId: "post-1"), .thread(quotePostId: "post-1")),
            (.reply(quotePostId: nil), .thread(quotePostId: nil)),
            (.dashboard, .tab), (.sidebar, .tab), (.search, .tab), (.notification, .tab), (.deepLink, .tab), (.other, .tab),
        ]
        for (origin, target) in table { #expect(DuckOpenTarget.decide(origin: origin) == target, "\(origin)") }
    }

    @Test func everyEntryTheWindowNamesLandsWhereItsSurfaceBelongs() {
        let tabs: [DuckOpenEntry] = [
            "homeCard", "homeContinue", "dashboardStreamDucks", "sidebarRow", "sidebarWorkspace", "streamDucks", "commandPalette",
            "deskNeedsYou", "deskGlance", "needsYouPill", "needsYouNext", "menuBarPopup", "restore", "backForward", "pin", "stage", "unknown",
        ]
        for e in tabs { #expect(DuckOpenTarget.decide(origin: DuckOpenOrigin.of(e)) == .tab, "\(e.word)") }
        let room: [DuckOpenEntry] = ["room", "roomCard", "roomAvatar", "roomMessage"]
        for e in room { #expect(DuckOpenTarget.decide(origin: DuckOpenOrigin.of(e)) == .thread(quotePostId: nil), "\(e.word)") }
        #expect(DuckOpenOrigin.of("roomReply") == .reply(quotePostId: nil))
    }
}

@Suite("Open a Duck: a thread from outside the Room")
struct DuckThreadEntryTests {
    @Test func theRoomItselfOnlySetsTheThread() {
        #expect(DuckThreadEntry.steps(roomShownForPond: true, stageOpen: false) == [.setThread])
    }

    @Test func fromElsewhereTheRoomComesForwardFirst() {
        #expect(DuckThreadEntry.steps(roomShownForPond: false, stageOpen: false) == [.showRoom, .setThread])
    }

    @Test func anOpenStageIsClosedBeforeTheRoomAndTheThread() {
        #expect(DuckThreadEntry.steps(roomShownForPond: false, stageOpen: true) == [.closeStage, .showRoom, .setThread])
        #expect(DuckThreadEntry.steps(roomShownForPond: true, stageOpen: true) == [.closeStage, .setThread])
    }
}

@MainActor
@Suite("Open a Duck: DuckOpener")
struct DuckOpenerTests {
    @Test func dashboardSidebarSearchNotificationsAndDeepLinksOpenTheDucksTab() {
        let entries: [DuckOpenEntry] = ["homeCard", "sidebarRow", "commandPalette", "deskNeedsYou", "restore"]
        for entry in entries {
            let rig = Rig()
            let k = rig.pip()
            #expect(rig.opener.open(k, from: entry) == .openedTab(pond: "b"), "\(entry.word)")
            #expect(rig.host.calls == ["remember", "tab:b:s-pip"], "\(entry.word)")
            #expect(rig.host.threads.isEmpty)
        }
    }

    @Test func aRoomClickOpensAThreadWithThatDuck() {
        let rig = Rig()
        let k = rig.pip()
        #expect(rig.opener.open(k, from: "roomAvatar") == .openedThread(pond: "b", quotePostId: nil))
        #expect(rig.host.calls == ["remember", "thread:b:s-pip"])
        #expect(rig.host.threads == [RoomThreadTarget(pondKey: "b", sessionId: "s-pip", quotePostId: nil)])
    }

    @Test func replyOpensAThreadThatQuotesTheMessage() {
        let rig = Rig()
        let k = rig.pip()
        #expect(rig.opener.open(k, from: "roomReply", quotePostId: "post-9") == .openedThread(pond: "b", quotePostId: "post-9"))
        #expect(rig.host.threads == [RoomThreadTarget(pondKey: "b", sessionId: "s-pip", quotePostId: "post-9")])
    }

    @Test func aClosedDuckIsBroughtBackBeforeItOpens() {
        let rig = Rig()
        let k = rig.pip(closed: true)
        #expect(rig.opener.open(k, from: "sidebarRow") == .openedTab(pond: "b"))
        #expect(rig.host.calls == ["remember", "markOpen", "tab:b:s-pip"])
    }

    @Test func aDuckThatCannotOpenIsRefusedWithWordsAndNothingMoves() {
        let rig = Rig()
        let k = key("s-pip")
        rig.host.facts[k] = DuckOpenInputs(sessionId: "s-pip", duckName: "Pip", duckPond: "b", pondIsNative: false, chatOnThisMac: true)
        let entries: [DuckOpenEntry] = ["sidebarRow", "roomAvatar"]
        for entry in entries { #expect(rig.opener.open(k, from: entry) == .refused(.ownerMacOnly(name: "Pip"))) }
        #expect(rig.host.calls == ["note", "note"])
        #expect(rig.host.notes.first == DuckOpenRefusal.ownerMacOnly(name: "Pip").words)
    }

    @Test func aMembersSharedDuckIsReadThroughItsTabNotOpenedHere() {
        let rig = Rig()
        let k = key("")
        rig.host.facts[k] = DuckOpenInputs(sessionId: "", duckName: "Pip", duckPond: "b", pondIsNative: false, chatOnThisMac: false, memberDuckId: "duck-1")
        #expect(rig.opener.open(k, from: "sidebarRow") == .memberReadOnly(pond: "b", duckId: "duck-1"))
        #expect(rig.host.calls.isEmpty)
    }

    @Test func aChatThatIsNotADuckOpensItsChatPage() {
        let rig = Rig()
        #expect(rig.opener.open(key("s-other"), from: "x") == .openedAsChatPage)
        #expect(rig.host.calls == ["plainChat:s-other"])
    }
}

@MainActor
@Suite("Open a Duck: MountLatch")
struct MountLatchTests {
    @Test func aPageThatLeftIsWaitedForAgain() async {
        let clock = TimeoutClock()
        let latch = MountLatch(clock: clock)
        latch.markMounted("b")
        latch.markUnmounted("b")
        let waiting = Task { await latch.mounted(pond: "b", timeout: .seconds(2)) }
        for _ in 0..<1_000 where clock.sleeperCount < 1 { await Task.yield() }
        clock.fire()
        #expect(await waiting.value == false)
    }
}
