import Foundation
import Testing
@testable import SqueakMacCore

/// `ChatSync` through its interface only: the real `NativeAdapter` and `NativeHostClient` over the scripted `FakeNativeHost`
/// (serving the timeline route in the real host's shape), a fake clock that sleeps instantly and remembers what it was told,
/// and what the app would read: `timeline`, `presentation`, the `onChange` calls.
@MainActor @Suite struct ChatSyncTests {
    // MARK: The host's log, in the wire shape (src/native/timeline-log.ts)

    enum Wire {
        static func start(_ seq: Int, _ turn: String, _ text: String, auto: Bool = false) -> [String: Any] {
            ["type": "turn.started", "turnId": turn, "promptMessageId": "native-\(seq)", "text": text, "auto": auto, "seq": seq]
        }
        static func step(_ seq: Int, _ turn: String, _ id: String, kind: String = "tool", label: String, status: String = "done") -> [String: Any] {
            ["type": "step.updated", "turnId": turn, "stepId": id, "kind": kind, "label": label, "status": status, "seq": seq]
        }
        static func reply(_ seq: Int, _ turn: String, _ id: String, _ text: String) -> [String: Any] {
            ["type": "reply.done", "turnId": turn, "messageId": id, "text": text, "seq": seq]
        }
        static func end(_ seq: Int, _ turn: String) -> [String: Any] { ["type": "turn.ended", "turnId": turn, "outcome": "done", "seq": seq] }

        /// A finished turn of three events starting at `seq`.
        static func turn(_ seq: Int, _ n: Int) -> [[String: Any]] {
            [start(seq, "t\(n)", "question \(n)"), reply(seq + 1, "t\(n)", "m\(n)", "answer \(n)"), end(seq + 2, "t\(n)")]
        }
        /// `count` finished turns, three events each.
        static func turns(_ count: Int) -> [[String: Any]] { (1...count).flatMap { turn(($0 - 1) * 3 + 1, $0) } }
        /// An empty turn the agent began by itself: nothing to draw.
        static func hidden(_ n: Int) -> [[String: Any]] {
            let seq = (n - 1) * 2 + 1
            return [start(seq, "a\(n)", "", auto: true), end(seq + 1, "a\(n)")]
        }
    }

    // MARK: Harness

    @MainActor final class Rig {
        let clock = FakeClock(maxTicks: .max)
        let host: FakeNativeHost
        let client: NativeHostClient
        let adapter: NativeAdapter
        let cache = ChatTimelineCache()
        let key = SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: NativeAdapter.keyPrefix + "c1")
        var changes: [ChatSync.Change] = []

        init() {
            host = FakeNativeHost(clock: clock)
            host.addChat("c1")
            client = NativeHostClient(
                baseURL: URL(string: "http://127.0.0.1:8479")!, transport: host, tokenProvider: { "tok" }, sendRetryDelays: [0, 0])
            adapter = NativeAdapter(host: client)
        }

        @MainActor func sync(cached: TurnTimeline? = nil, useCache: Bool = true) -> ChatSync {
            let s = ChatSync(
                key: key, source: NativeChatSyncSource(adapter: adapter, host: client, session: NativeAdapter.started(NativeSession(id: "c1"))),
                clock: clock, cache: useCache ? cache : nil, cached: cached)
            s.onChange = { [unowned self] in changes.append($0) }
            return s
        }

        var timelineReads: Int { host.log.filter { $0 == "GET /native/sessions/c1/timeline" }.count }
    }

    private static let now = Date(timeIntervalSince1970: 1_800_000_100)

    private func texts(_ s: ChatSync) -> [String] { s.presentation(now: Self.now).messages.map(\.text) }

    private func event(_ json: [String: Any]) -> TimelineEvent {
        try! JSONDecoder().decode(TimelineEvent.self, from: JSONSerialization.data(withJSONObject: json))
    }

    // MARK: Opening

    @Test func firstOpenPaintsTheCachedTimelineThenTheHostPage() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(2))
        var held = TurnTimeline()
        held.load(Wire.turn(1, 1).map(event), hasEarlier: false)
        rig.cache.remember(held, for: rig.key)

        let sync = rig.sync()
        #expect(texts(sync) == ["question 1", "answer 1"])
        #expect(sync.ready == false)
        await sync.open()
        await sync.settled()
        #expect(sync.ready)
        #expect(texts(sync) == ["question 1", "answer 1", "question 2", "answer 2"])
        #expect(rig.cache[rig.key]?.turns.count == 2)
        #expect(rig.changes.contains(.timeline))
    }

    @Test func aGivenCachedTimelineWinsOverTheCache() async {
        let rig = Rig()
        var held = TurnTimeline()
        held.load(Wire.turn(1, 7).map(event), hasEarlier: false)
        #expect(texts(rig.sync(cached: held)) == ["question 7", "answer 7"])
    }

    @Test func theCacheKeepsTwelveChats() async {
        let cache = ChatTimelineCache()
        var t = TurnTimeline()
        t.load(Wire.turn(1, 1).map(event), hasEarlier: false)
        for n in 0..<15 { cache.remember(t, for: SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:x\(n)")) }
        #expect(cache.count == ChatTimelineCache.limit)
        // A timeline with no baseline is not worth keeping.
        cache.remember(TurnTimeline(), for: SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:none"))
        #expect(cache[SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:none")] == nil)
    }

    @Test func aFailedFirstReadIsRetriedSpacedAndTheChatIsNeverBlank() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(1))
        rig.host.failNextTimelineReads = 3
        let sync = rig.sync()
        await sync.open()
        #expect(sync.ready == false)
        await sync.settled()
        #expect(sync.ready)
        #expect(texts(sync) == ["question 1", "answer 1"])
        #expect(Array(rig.clock.recordedSleeps.prefix(3)) == [.seconds(1.5), .seconds(3), .seconds(4.5)])
        #expect(rig.timelineReads == 4)
    }

    @Test func retriesStopAfterFiveAndAResyncStartsAgain() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(1))
        rig.host.failNextTimelineReads = 100
        let sync = rig.sync()
        await sync.open()
        await sync.settled()
        #expect(sync.ready == false)
        #expect(rig.clock.recordedSleeps == [1.5, 3, 4.5, 6, 7.5].map { .seconds($0) })
        #expect(rig.timelineReads == 1 + ChatSync.maxRetries)
        // One chain at a time: a resync while the host is still down does not start a second one beside it.
        await sync.resync()
        await sync.settled()
        #expect(rig.timelineReads == 2 * (1 + ChatSync.maxRetries))
        rig.host.failNextTimelineReads = 0
        await sync.resync()
        #expect(sync.ready)
        #expect(texts(sync) == ["question 1", "answer 1"])
    }

    /// A 404 is a failed read like any other: the chat stays blank-free and keeps reading until the route answers.
    @Test func aRouteThatAnswers404IsRetriedUntilItAnswers() async {
        let rig = Rig()  // the chat has no timeline log yet: 404
        let sync = rig.sync()
        await sync.open()
        #expect(sync.ready == false)
        rig.host.setTimeline("c1", events: Wire.turns(1))
        await sync.settled()
        #expect(sync.ready)
        #expect(texts(sync) == ["question 1", "answer 1"])
    }

    // MARK: Resuming

    @Test func aHostLogBehindThisMacsIsResetAndLoadedAgain() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(3))
        let sync = rig.sync()
        await sync.open()
        #expect(texts(sync).count == 6)
        // The host's database was reset: a shorter log with other words.
        rig.host.setTimeline("c1", events: [Wire.start(1, "n1", "fresh start"), Wire.reply(2, "n1", "nm1", "fresh answer"), Wire.end(3, "n1")])
        await sync.resync()
        await sync.settled()
        #expect(sync.ready)
        #expect(texts(sync) == ["fresh start", "fresh answer"])
    }

    @Test func aResyncTakesOnlyWhatIsNew() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(1))
        let sync = rig.sync()
        _ = await sync.open()
        // open() leaves a details read in flight: let it land so it cannot interleave with what is asserted below.
        await sync.settled()
        rig.host.appendTimeline("c1", Wire.turn(4, 2))
        await sync.resync()
        await sync.settled()
        #expect(texts(sync) == ["question 1", "answer 1", "question 2", "answer 2"])
        // Two reads of the log: the first page, then only what is after the last seq held (3, the first turn's end).
        let reads = rig.host.requests.filter { $0.hasPrefix("GET /native/sessions/c1/timeline") }
        #expect(reads.count == 2)
        #expect(reads.last?.hasSuffix("?since=3") == true)
    }

    @Test func aGapTheHostCannotFillIsSteppedOver() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: [Wire.start(1, "t1", "question 1"), Wire.step(2, "t1", "tu1", label: "Read a file", status: "running")])
        let sync = rig.sync()
        _ = await sync.open()
        // The host trimmed 3...5; seq 6 arrives and the host has nothing to fill the hole with.
        await sync.apply(event(Wire.reply(6, "t1", "m1", "after the gap")))
        #expect(sync.timeline.gapSince == nil)
        #expect(texts(sync) == ["question 1", "after the gap"])
        // A later event is not held behind it.
        await sync.apply(event(Wire.end(7, "t1")))
        #expect(sync.timeline.lastSeq == 7)
    }

    // MARK: Older turns

    @Test func anEmptyNewestPageReadsOlderTurnsByItself() async {
        let rig = Rig()
        // Twelve turns that draw nothing sit on top of older ones that do.
        let older = Wire.turns(5)
        let top = older.last!["seq"] as! Int
        let hidden: [[String: Any]] = (0..<12).flatMap { n -> [[String: Any]] in
            let seq = top + n * 2 + 1
            return [Wire.start(seq, "a\(n)", "", auto: true), Wire.end(seq + 1, "a\(n)")]
        }
        rig.host.setTimeline("c1", events: older + hidden)
        let sync = rig.sync()
        _ = await sync.open()
        await sync.settled()
        #expect(texts(sync).count == 10)
        #expect(sync.presentation(now: Self.now).paging.reachedStart)
        #expect(sync.olderLoading == false)
    }

    @Test func theEmptyViewPagesAtMostFourTimes() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: (1...100).flatMap { Wire.hidden($0) })
        let sync = rig.sync()
        _ = await sync.open()
        await sync.settled()
        #expect(sync.timeline.turns.count == TimelinePaging.firstPage + ChatSync.emptyViewBudget * TimelinePaging.olderPage)
        #expect(sync.timeline.hasEarlier)
        #expect(texts(sync).isEmpty)
        // The first read, then one older page per budget step.
        #expect(rig.timelineReads == 1 + ChatSync.emptyViewBudget)
    }

    @Test func loadEarlierPlacesOlderTurnsAboveAndAFailureSetsTheError() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(30))
        let sync = rig.sync()
        _ = await sync.open()
        #expect(sync.timeline.turns.count == TimelinePaging.firstPage)
        let before = sync.presentation(now: Self.now).rowIds

        rig.host.failNextTimelineReads = 1
        sync.loadEarlier()
        #expect(sync.olderLoading)
        #expect(sync.presentation(now: Self.now).paging.loading)
        await sync.settled()
        #expect(sync.olderLoading == false)
        #expect(sync.olderError == "Couldn't load earlier messages")
        #expect(sync.presentation(now: Self.now).paging.error == "Couldn't load earlier messages")
        #expect(sync.presentation(now: Self.now).rowIds == before)

        sync.loadEarlier()  // a retry
        #expect(sync.olderError == nil)
        await sync.settled()
        let after = sync.presentation(now: Self.now).rowIds
        #expect(after.count == 2 * TimelinePaging.olderPage)
        #expect(Array(after.suffix(before.count)) == before)
    }

    @Test func oneLoadAtATime() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(30))
        let sync = rig.sync()
        _ = await sync.open()
        let reads = rig.timelineReads
        sync.loadEarlier()
        sync.loadEarlier()
        await sync.settled()
        #expect(rig.timelineReads == reads + 1)
    }

    // MARK: Events

    @Test func duplicateAndReplayedEventsChangeNothing() async {
        let rig = Rig()
        let log = Wire.turns(2) + [Wire.start(7, "t3", "third"), Wire.step(8, "t3", "tu1", label: "Running", status: "running")]
        rig.host.setTimeline("c1", events: log)
        let sync = rig.sync()
        _ = await sync.open()
        await sync.settled()
        let shown = sync.presentation(now: Self.now)
        for e in log { await sync.apply(event(e)) }
        for e in log.reversed() { await sync.apply(event(e)) }
        await sync.settled()
        #expect(sync.presentation(now: Self.now) == shown)
        #expect(sync.presentation(now: Self.now).rowIds == ["t1", "t2", "t3"])
    }

    @Test func aStreamEventReportsAnEventAndADeltaOnlyTheText() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: [Wire.start(1, "t1", "question")])
        let sync = rig.sync()
        _ = await sync.open()
        rig.changes = []
        await sync.apply(event(Wire.step(2, "t1", "tu1", label: "Running", status: "running")))
        #expect(rig.changes == [.event])
        rig.changes = []
        sync.apply(ReplyDelta(turnId: "t1", blockKey: "b", offset: 0, text: "Hel"))
        sync.apply(ReplyDelta(turnId: "t1", blockKey: "b", offset: 3, text: "lo"))
        #expect(rig.changes == [.delta, .delta])
        #expect(sync.streamingText == "Hello")
    }

    @Test func aPressIsARowAtOnceAndFailureAndDiscardAreRowsToo() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(1))
        let sync = rig.sync()
        _ = await sync.open()
        let nonce = UUID()
        sync.sendPressed(nonce: nonce, text: "next one")
        #expect(texts(sync).last == "next one")
        sync.sendFailed(nonce: nonce, reason: "offline")
        let m = sync.presentation(now: Self.now).messages.last!
        #expect(m.state == .notSent(reason: "offline"))
        sync.discard(id: m.id)
        #expect(texts(sync) == ["question 1", "answer 1"])
    }

    @Test func aPressBeforeTheFirstReadKeepsItsRowAndTheHostPageDoesNotDuplicateIt() async {
        let rig = Rig()
        let nonce = UUID()
        // The host already knows the turn the press started (same nonce) by the time the first page lands.
        var started = Wire.start(4, "t2", "next one")
        started["clientNonce"] = nonce.uuidString
        rig.host.setTimeline("c1", events: Wire.turns(1) + [started])
        let sync = rig.sync(useCache: false)
        sync.sendPressed(nonce: nonce, text: "next one")
        #expect(texts(sync) == ["next one"])
        await sync.open()
        await sync.settled()
        #expect(texts(sync) == ["question 1", "answer 1", "next one"])
        #expect(sync.timeline.turns.filter { $0.clientNonce == nonce.uuidString || $0.turnId == "t2" }.count == 1)
    }

    @Test func aClosedSyncChangesNothingAndTellsNoOne() async {
        let rig = Rig()
        rig.host.setTimeline("c1", events: Wire.turns(1))
        let sync = rig.sync()
        _ = await sync.open()
        sync.close()
        rig.changes = []
        await sync.apply(event(Wire.start(4, "t2", "late")))
        sync.sendPressed(nonce: UUID(), text: "late")
        await sync.resync()
        #expect(rig.changes.isEmpty)
        #expect(texts(sync) == ["question 1", "answer 1"])
    }

    // MARK: Details

    @Test func detailsDecorateExistingStepsAndNeverAddRows() async {
        let rig = Rig()
        rig.host.user("c1", "list files")  // row 1, the prompt (native-1)
        rig.host.tool("c1", toolId: "tu1", name: "Bash", input: ["command": "ls"])
        rig.host.toolResult("c1", toolId: "tu1", "a.txt\nb.txt")
        rig.host.setTimeline("c1", events: [
            Wire.start(1, "t1", "list files"), Wire.step(2, "t1", "tu1", label: "Running ls"), Wire.reply(3, "t1", "m1", "two files"), Wire.end(4, "t1"),
        ])
        let sync = rig.sync()
        _ = await sync.open()
        let bare = sync.presentation(now: Self.now)
        #expect(bare.turnWork["t1"]?.first(where: { $0.toolId == "tu1" })?.detail == nil)
        await sync.settled()
        let decorated = sync.presentation(now: Self.now)
        guard case .output(let command, _, let ok)? = decorated.turnWork["t1"]?.first(where: { $0.toolId == "tu1" })?.detail else {
            Issue.record("no output detail: \(String(describing: decorated.turnWork)) details=\(sync.details)")
            return
        }
        #expect(command == "ls" && ok == true)
        // The same rows, in the same order, with the same ids.
        #expect(decorated.rowIds == bare.rowIds)
        #expect(decorated.messages == bare.messages)
        #expect(decorated.turnWork["t1"]?.count == bare.turnWork["t1"]?.count)
        #expect(Array(sync.details.keys) == ["tu1"])
        // The 800 ms wait is the clock's, not a real one.
        #expect(rig.clock.recordedSleeps.contains(.milliseconds(800)))
    }

    @Test func detailsForAStepTheTimelineLacksAreIgnored() async {
        let rig = Rig()
        rig.host.user("c1", "list files")
        rig.host.tool("c1", toolId: "ghost", name: "Bash", input: ["command": "ls"])
        rig.host.toolResult("c1", toolId: "ghost", "x")
        rig.host.setTimeline("c1", events: [Wire.start(1, "t1", "list files"), Wire.reply(2, "t1", "m1", "done"), Wire.end(3, "t1")])
        let sync = rig.sync()
        _ = await sync.open()
        let bare = sync.presentation(now: Self.now)
        await sync.settled()
        #expect(sync.presentation(now: Self.now).rowIds == bare.rowIds)
        #expect(sync.presentation(now: Self.now).messages == bare.messages)
        #expect(sync.presentation(now: Self.now).turnWork == bare.turnWork)
    }

    // MARK: Whatever the order

    /// A source that holds the whole log in memory: the first read finds nothing (the sync starts empty), later reads fill what is missing.
    private struct MemorySource: ChatSyncSource {
        let log: [TimelineEvent]
        func timeline(since: Int?, turns: Int?, before: Int?) async throws -> TimelinePage {
            guard let since else { return TimelinePage(events: [], lastSeq: 0, hasEarlier: false) }
            return TimelinePage(events: log.filter { $0.seq > since }, lastSeq: log.last?.seq ?? 0, hasEarlier: false)
        }
        func details(fromPromptSeq: Int) async -> [String: ToolDetail]? { nil }
    }

    @Test func eventsInAnyOrderWithCopiesEndInTheSameChatAndNeverLoseWords() async {
        let log = Log.busyChat()
        var reference = TurnTimeline()
        reference.load(log, hasEarlier: false)
        let expected = TimelinePresentation(reference, now: Self.now)

        for seed in 0..<25 {
            var rng = SplitMix(state: UInt64(seed) &+ 1)
            var arrivals = log.shuffled(using: &rng)
            // Copies of some, replayed at random places.
            for e in log where Int.random(in: 0..<3, using: &rng) == 0 { arrivals.insert(e, at: Int.random(in: 0...arrivals.count, using: &rng)) }

            let sync = ChatSync(
                key: SessionKey(provider: "claude-squeak", hostSessionId: "squeak-native:p\(seed)"), source: MemorySource(log: log),
                clock: FakeClock(maxTicks: .max))
            _ = await sync.open()
            var seen: Set<String> = []
            for e in arrivals {
                await sync.apply(e)
                let words = Set(sync.presentation(now: Self.now).messages.map(\.text))
                #expect(seen.isSubset(of: words), "seed \(seed): a message vanished")
                seen.formUnion(words)
                #expect(sync.timeline.gapSince == nil, "seed \(seed): left behind a gap")
            }
            await sync.settled()
            let got = sync.presentation(now: Self.now)
            #expect(got.messages == expected.messages, "seed \(seed)")
            #expect(got.rowIds == expected.rowIds, "seed \(seed)")
            #expect(got.segments == expected.segments, "seed \(seed)")
        }
    }
}
