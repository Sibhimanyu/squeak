import Foundation
import Testing

@testable import SqueakMacCore

// A Duck opens one way, through `DuckOpener`: these tests drive its one verb (`open`) with a fake host that records every effect in
// order, and a manual clock the test fires by hand (no test sleeps).

private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }

private func card(_ id: String, session: String) -> WorkCard {
    WorkCard(
        id: id, postId: "p-\(id)", title: "Fix the footer", askedBy: WorkPerson(kind: .person, id: "owner", name: "Sibhi"),
        duck: WorkDuck(duckId: "d-\(session)", name: "Pip", sessionId: session), status: .working, startedAt: 1_000, endedAt: nil, outcome: nil)
}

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
    var facts: [SessionKey: DuckOpenInputs] = [:]
    var zoom: [String: DuckZoomState] = [:]
    var zoomOutcome: RoomZoom.Outcome = .zoomed

    func duckOpenInputs(for key: SessionKey) -> DuckOpenInputs? { facts[key] }
    func showPlainChat(_ key: SessionKey) { calls.append("plainChat:\(key.hostSessionId)") }
    func rememberWorkspace(_ key: SessionKey) { calls.append("remember") }
    func markDuckOpen(_ key: SessionKey) { calls.append("markOpen") }
    func showRoom(of pond: String) { calls.append("showRoom:\(pond)") }
    func zoomState(pond: String) -> DuckZoomState? { zoom[pond] ?? DuckZoomState(isActive: false, sessionKey: nil, phase: .idle) }
    func dismissZoom(pond: String) { calls.append("dismissZoom:\(pond)"); zoom[pond] = nil }
    func zoomIn(pond: String, target: RoomZoom.Target, key: SessionKey, sessionId: String) -> RoomZoom.Outcome {
        switch target {
        case .card(let id): calls.append("zoomIn:\(pond):card:\(id)")
        case .session: calls.append("zoomIn:\(pond):session")
        }
        if zoomOutcome == .zoomed { zoom[pond] = DuckZoomState(isActive: true, sessionKey: key, phase: .zoomingIn) }
        return zoomOutcome
    }
    func note(_ words: String) { calls.append("note"); notes.append(words) }
    func log(_ line: String, error: Bool) {}
}

@MainActor
private struct Rig {
    let host = FakeDuckOpenHost()
    let clock = TimeoutClock()
    let latch: MountLatch
    let opener: DuckOpener

    init() {
        latch = MountLatch(clock: clock)
        opener = DuckOpener(host: host, mounts: latch)
    }

    /// Pip: a Duck of Pond `b` (Closed or not), the window on `shown` (its Room or not).
    func pip(pond: String = "b", closed: Bool = false, cards: [WorkCard] = [], shown: String? = "a", roomShown: Bool = false) -> SessionKey {
        let k = key("s-pip")
        host.facts[k] = DuckOpenInputs(
            sessionId: "s-pip", duckName: "Pip", duckPond: pond, pondIsNative: true, chatOnThisMac: true, isClosed: closed, cards: cards,
            shownPond: shown, roomShown: roomShown)
        return k
    }

    /// Lets the opener's task reach its wait for the page.
    func untilWaiting(_ count: Int = 1) async {
        for _ in 0..<1_000 where clock.sleeperCount < count { await Task.yield() }
        #expect(clock.sleeperCount >= count)
    }
}

@MainActor
@Suite("Open a Duck: DuckOpener")
struct DuckOpenerTests {
    @Test func aClosedDuckInAnotherPondOpensFromTheDashboardSwitchesPondWaitsForTheMountThenZooms() async {
        let rig = Rig()
        let k = rig.pip(closed: true, cards: [card("t1", session: "s-pip")], shown: "a", roomShown: false)
        let task = rig.opener.open(k, from: "dashboardRow")
        await rig.untilWaiting()
        // Switched Pond and still waiting: nothing zoomed yet.
        #expect(rig.host.calls == ["remember", "markOpen", "dismissZoom:a", "showRoom:b"])
        rig.latch.markMounted("b")
        #expect(await task.value == .zoomed(pond: "b"))
        #expect(rig.host.calls == ["remember", "markOpen", "dismissZoom:a", "showRoom:b", "zoomIn:b:card:t1"])
        #expect(rig.host.notes.isEmpty)
    }

    @Test func aPageThatNeverMountsSaysSoAndZoomsNothing() async {
        let rig = Rig()
        let k = rig.pip(cards: [card("t1", session: "s-pip")])
        let task = rig.opener.open(k, from: "dashboardRow")
        await rig.untilWaiting()
        rig.clock.fire()
        #expect(await task.value == .pageNeverMounted)
        #expect(rig.host.notes == ["Pip couldn\u{2019}t be opened."])
        #expect(!rig.host.calls.contains { $0.hasPrefix("zoomIn") })
        #expect(rig.host.calls.last == "note")
    }

    @Test func aPageAlreadyUpIsNotWaitedFor() async {
        let rig = Rig()
        rig.latch.markMounted("b")
        let k = rig.pip(cards: [card("t1", session: "s-pip")])
        #expect(await rig.opener.open(k, from: "x").value == .zoomed(pond: "b"))
        #expect(rig.clock.sleeperCount == 0)
    }

    @Test func anotherDucksZoomLeavesBeforeTheNewZoom() async {
        let rig = Rig()
        let k = rig.pip(cards: [card("t1", session: "s-pip")], shown: "b", roomShown: true)
        rig.host.zoom["b"] = DuckZoomState(isActive: true, sessionKey: key("s-other"), phase: .zoomed)
        #expect(await rig.opener.open(k, from: "sidebarRow").value == .zoomed(pond: "b"))
        #expect(rig.host.calls == ["remember", "dismissZoom:b", "zoomIn:b:card:t1"])
    }

    @Test func theSameDuckAlreadyZoomedAndStayingIsANoOp() async {
        let rig = Rig()
        let k = rig.pip(cards: [card("t1", session: "s-pip")], shown: "b", roomShown: true)
        rig.host.zoom["b"] = DuckZoomState(isActive: true, sessionKey: k, phase: .zoomed)
        #expect(await rig.opener.open(k, from: "sidebarRow").value == .zoomed(pond: "b"))
        #expect(rig.host.calls == ["remember"])
    }

    @Test func theSameDuckClosingLeavesAndZoomsAgain() async {
        let rig = Rig()
        let k = rig.pip(cards: [card("t1", session: "s-pip")], shown: "b", roomShown: true)
        rig.host.zoom["b"] = DuckZoomState(isActive: true, sessionKey: k, phase: .zoomingOut)
        #expect(await rig.opener.open(k, from: "sidebarRow").value == .zoomed(pond: "b"))
        #expect(rig.host.calls == ["remember", "dismissZoom:b", "zoomIn:b:card:t1"])
    }

    @Test func anIdleDuckWithNoCardZoomsAsABareSession() async {
        let rig = Rig()
        let k = rig.pip(cards: [], shown: "b", roomShown: true)
        #expect(await rig.opener.open(k, from: "sidebarRow").value == .zoomed(pond: "b"))
        #expect(rig.host.calls == ["remember", "zoomIn:b:session"])
        #expect(rig.host.notes.isEmpty)
    }

    @Test func aSecondClickSupersedesTheFirstWhileItWaits() async {
        let rig = Rig()
        let k = rig.pip(cards: [card("t1", session: "s-pip")])
        let first = rig.opener.open(k, from: "homeCard")
        await rig.untilWaiting()
        let second = rig.opener.open(k, from: "sidebarRow")
        await rig.untilWaiting(2)
        rig.latch.markMounted("b")
        #expect(await first.value == .superseded)
        #expect(await second.value == .zoomed(pond: "b"))
        #expect(rig.host.calls.filter { $0.hasPrefix("zoomIn") } == ["zoomIn:b:card:t1"])
    }

    @Test func cardsThatArriveWhileThePageMountsAreUsed() async {
        let rig = Rig()
        let k = rig.pip(cards: [])
        let task = rig.opener.open(k, from: "x")
        await rig.untilWaiting()
        _ = rig.pip(cards: [card("t9", session: "s-pip")])
        rig.latch.markMounted("b")
        #expect(await task.value == .zoomed(pond: "b"))
        #expect(rig.host.calls.last == "zoomIn:b:card:t9")
    }

    @Test func aDuckThatCannotZoomIsRefusedWithWordsAndNothingMoves() async {
        let rig = Rig()
        let k = key("s-pip")
        rig.host.facts[k] = DuckOpenInputs(sessionId: "s-pip", duckName: "Pip", duckPond: "b", pondIsNative: false, chatOnThisMac: true)
        #expect(await rig.opener.open(k, from: "x").value == .refused(.ownerMacOnly(name: "Pip")))
        #expect(rig.host.calls == ["note"])
        #expect(rig.host.notes == [DuckOpenRefusal.ownerMacOnly(name: "Pip").words])
    }

    @Test func aChatThatIsNotADuckOpensItsChatPage() async {
        let rig = Rig()
        #expect(await rig.opener.open(key("s-other"), from: "x").value == .openedAsChatPage)
        #expect(rig.host.calls == ["plainChat:s-other"])
    }

    @Test func aZoomThatFindsNoChatSaysSo() async {
        let rig = Rig()
        let k = rig.pip(cards: [], shown: "b", roomShown: true)
        rig.host.zoomOutcome = .openChat
        #expect(await rig.opener.open(k, from: "x").value == .refused(.notOnThisMac(name: "Pip")))
        #expect(rig.host.notes == [DuckOpenRefusal.notOnThisMac(name: "Pip").words])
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
