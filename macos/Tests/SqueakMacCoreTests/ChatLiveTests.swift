import Foundation
import Testing
@testable import SqueakMacCore

/// `ChatLive` through its interface: the real `ChatLive` and `ChatSync` over the real adapter and host client, the scripted
/// host (it writes the timeline as the real host does), a stream the test controls and a clock only the test moves.
@MainActor @Suite struct ChatLiveTests {
    @MainActor private struct Rig {
        let clock: ManualClock
        let host: FakeNativeHost
        let screen: ChatScreen
        var live: ChatLive { screen.live! }
        func count(_ line: String) -> Int { host.log.filter { $0 == line }.count }
    }

    private func rig(_ configure: (FakeNativeHost) -> Void = { _ in }) async -> Rig {
        let clock = ManualClock()
        let host = FakeNativeHost(clock: clock)
        host.addChat("c1")
        host.projectTimeline("c1")
        configure(host)
        let cache = EncryptedCache(configuration: .init(directory: tempDirectory()), keyStore: MemoryKeyStore())
        let screen = ChatScreen(host: host, clock: clock, cache: cache)
        await screen.launch()
        await screen.open()
        return Rig(clock: clock, host: host, screen: screen)
    }

    private func texts(_ s: ChatScreen) -> [String] { s.shownMessages.map(\.text) }

    // MARK: The watchdog

    @Test func silenceAfterASendReconnectsTheStreamOnce() async {
        let r = await rig { $0.onSend = { _, _, _, _ in false } }  // the host takes the message and says nothing
        let s = r.screen
        #expect(s.feed.opened.count == 1)
        await s.send("go")

        await s.tick(2)
        #expect(s.feed.opened.count == 1)
        await s.tick(1)
        // Three seconds of silence after the press: the stream is dropped and opened again from what the Mac has.
        #expect(await waitUntil { s.feed.opened.count == 2 })
        #expect(s.log.lines.contains("native stream reconnect #1 after seq 0"))
        // A restarted host has no warm runner: the reconnect asks for one.
        #expect(await waitUntil { r.host.log.contains("POST /native/sessions/c1/warm") })
        // Once per send: more silence does not cut it again.
        await s.tick(6)
        #expect(s.feed.opened.count == 2)
    }

    @Test func aWordFromTheHostKeepsTheStreamOpen() async {
        let r = await rig()
        let s = r.screen
        await s.send("go")  // the host answers with its row and `working`
        await s.tick(5)
        #expect(s.feed.opened.count == 1)
    }

    // MARK: The poll

    @Test func thePollReadsWhatTheStreamMissed() async {
        let r = await rig()
        let s = r.screen, h = r.host
        await s.send("go")
        // The host writes the reply, but the stream never carries it to the Mac.
        h.say("c1", "Hello.")
        h.setStatus("c1", "idle", turnEnded: true)
        _ = h.takeStreamed()
        #expect(texts(s) == ["go"])
        let reads = r.count("GET /native/sessions/c1/timeline")

        // Waiting on the first agent row, the host is asked every 3 s: its record, then the timeline after the last seq.
        await s.tick(3)
        #expect(await waitUntil { texts(s) == ["go", "Hello."] })
        #expect(r.count("GET /native/sessions/c1/timeline") > reads)
        #expect(s.info?.status == "idle")
    }

    // MARK: Resuming

    @Test func aReconnectResumesFromTheNewestSeqsAndLosesNothing() async {
        let r = await rig()
        let s = r.screen, h = r.host
        await s.send("go")
        await s.deliver(h.say("c1", "First."))
        let rows = h.chat("c1").rows.last?["seq"] as? Int
        let held = s.live!.sync.timeline.lastSeq
        #expect(rows == 2 && held > 0)

        // The connection drops; the host goes on writing while the Mac has none.
        s.feed.drop()
        h.say("c1", "Second.")
        h.setStatus("c1", "idle", turnEnded: true)
        _ = h.takeStreamed()
        #expect(await waitUntil { s.feed.opened.count == 2 })
        #expect(s.feed.opened[1] == StreamFeed.Open(after: rows!, timelineAfter: held))
        // The replay brings what was missed, once.
        #expect(await waitUntil { texts(s) == ["go", "First.", "Second."] })
        #expect(s.timeline.turns.count == 1)
        #expect(s.live!.lastSeq == 3)
        // Reading the host again after a drop: its record, requests and queue.
        #expect(s.log.lines.contains("native stream reconnect #1 after seq 2"))
    }

    // MARK: Status

    @Test func aRepeatedStatusDoesNotReadTheHostsRecordAgain() async {
        let r = await rig()
        let s = r.screen, h = r.host
        let base = r.count("GET /native/sessions/c1")
        let nudged = s.nudges

        await s.deliver(h.setStatus("c1", "working"))
        #expect(r.count("GET /native/sessions/c1") == base + 1)
        #expect(s.nudges == nudged + 1)
        // The host repeats `working` each time the context count moves: no read, no nudge.
        await s.deliver(h.setStatus("c1", "working"))
        await s.deliver(h.setStatus("c1", "working"))
        #expect(r.count("GET /native/sessions/c1") == base + 1)
        #expect(s.nudges == nudged + 1)
        // The word itself still reaches the info at once.
        #expect(s.info?.status == "working")

        await s.deliver(h.setStatus("c1", "idle"))
        #expect(r.count("GET /native/sessions/c1") == base + 2)
        #expect(s.nudges == nudged + 2)
        #expect(s.info?.status == "idle")
    }

    // MARK: The card and the queue

    @Test func aRequestTheStreamMissedIsReadFromTheHostWhenTheStatusSaysWaiting() async {
        let r = await rig()
        let s = r.screen, h = r.host
        h.askQuestion("c1", rid: "r1", question: "Which?", options: ["Red", "Blue"])
        _ = h.takeStreamed()  // the request frame never reached the Mac
        let reads = r.count("GET /native/sessions/c1/requests")
        #expect(s.card == nil)

        await s.deliver(h.setStatus("c1", "awaiting_answer"))
        #expect(s.card?.kind == .question)
        #expect(r.count("GET /native/sessions/c1/requests") == reads + 1)

        // With the card showing, the same status needs no read.
        await s.deliver(h.setStatus("c1", "awaiting_answer"))
        #expect(r.count("GET /native/sessions/c1/requests") == reads + 1)
        // A status that is not waiting takes the card away.
        await s.deliver(h.setStatus("c1", "working"))
        #expect(s.card == nil)
    }

    @Test func aQueuedCardTheHostNeverListsIsPrunedAfterItsGrace() async {
        let r = await rig()
        let s = r.screen
        let at = r.clock.now()
        s.live!.updatePending {
            $0.beginLocal(id: "l1", text: "later", steer: false, at: at)
            $0.settleLocal(id: "l1", accepted: true, queued: true)
        }
        #expect(s.cards == ["Queued: later"] || s.cards == ["Sending: later"])
        await s.tick(5)
        #expect(s.cards.count == 1)
        await s.tick(1)
        #expect(s.cards.isEmpty)
    }

    @Test func aPendingItemTheHostListsReplacesThePressAndAnEventMarksThatTheHostSendsThem() async {
        let r = await rig()
        let s = r.screen, h = r.host
        #expect(s.live!.hostSendsPending == false)
        await s.deliver(h.addPending("c1", "q1", text: "next", state: "queued"))
        #expect(s.live!.hostSendsPending)
        #expect(s.cards == ["Queued: next"])
        await s.deliver(h.removePending("c1", "q1", consumed: false))
        #expect(s.cards.isEmpty)
    }

    // MARK: Closing

    @Test func nothingChangesAfterTheChatCloses() async {
        let r = await rig()
        let s = r.screen, h = r.host
        await s.send("go")
        await s.deliver(h.say("c1", "Done."), h.setStatus("c1", "idle", turnEnded: true))
        let live = s.live!
        var seen: [ChatLive.Change] = []
        live.onChange = { seen.append($0) }
        let timeline = live.sync.timeline
        let info = live.info

        await s.leave()
        #expect(s.feed.isOpen == false)

        // The host goes on; nothing it says, and no call the app makes, reaches the closed chat.
        h.user("c1", "more")
        h.setStatus("c1", "working")
        let late = h.takeStreamed()
        for e in late { s.feed.send(e) }
        live.show(requests: [])
        live.clearCard()
        live.sendPressed()
        live.updatePending { $0.beginLocal(id: "x", text: "x", steer: false, at: r.clock.now()) }
        if let info { live.adopt(info: NativeSession(id: "other")); #expect(live.info == info) }
        await live.refreshPending()
        await live.sync.resync()
        for _ in 0..<200 { await Task.yield() }
        #expect(seen.isEmpty)
        #expect(live.sync.timeline == timeline)
        #expect(live.pending.locals.isEmpty)
        #expect(live.eventsHandled == s.live!.eventsHandled)
    }

    @Test func aChatThatIsCancelledEndsItsRun() async {
        let r = await rig()
        let s = r.screen
        await s.leave()
        #expect(s.feed.isOpen == false)
        #expect(r.clock.sleeping == 0)
    }
}
