import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Local sends against the transcript")
struct LocalSendTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func host(_ id: String, _ role: MessageRole, _ text: String, at offset: TimeInterval) -> ChatMessage {
        ChatMessage(id: id, role: role, text: text, at: t0.addingTimeInterval(offset), turnId: "t")
    }

    /// A broker focused on one chat whose transcript is `transcript`, with the clock at `t0`.
    func broker(_ transcript: [ChatMessage], state: SessionState = .finished) async -> (Broker, FakeAdapter, FakeClock, SessionKey) {
        let s = makeSession("c1", state: state)
        let a = FakeAdapter(sessions: [s])
        await a.setTranscript(transcript)
        let clock = FakeClock(start: t0)
        let b = Broker(adapters: [a], clock: clock)
        await b.refresh()
        await b.setFocused(s.key)
        await b.refreshTranscript()
        return (b, a, clock, s.key)
    }

    @Test func aSendTheTranscriptShowsWithAttachmentMarkersIsConfirmedNotDrawnTwice() async {
        let (b, a, _, key) = await broker([host("old", .assistant, "earlier", at: -60)])
        await b.send("look at this", to: key)
        // The transcript's copy carries an attachment marker, and the agent has already answered.
        await a.setTranscript([
            host("old", .assistant, "earlier", at: -60),
            host("u1", .user, "look at this [Image #1]", at: 1),
            host("a1", .assistant, "I see it.", at: 20),
        ])
        await b.refreshTranscript()
        let shown = await b.messages(for: key)
        #expect(shown.map(\.id) == ["old", "u1", "a1"])
        #expect(shown[1].state == .confirmed)
        // The prompt is never after the reply, and no "Starting…" follows it.
        #expect(!ChatTimeline.isWorking(messages: shown, state: .finished, now: t0.addingTimeInterval(25)))
    }

    @Test func aDeliveredSendTheTranscriptMovedPastIsDroppedOnceTheAgentIsDone() async {
        let (b, a, _, key) = await broker([host("old", .assistant, "earlier", at: -60)])
        await b.send("text the host stored differently", to: key)
        #expect(await b.messages(for: key).last?.text == "text the host stored differently")
        await a.setTranscript([
            host("old", .assistant, "earlier", at: -60),
            host("u1", .user, "something else entirely", at: 1),
            host("a1", .assistant, "done", at: 20),
        ])
        await b.refreshTranscript()
        #expect(await b.messages(for: key).map(\.id) == ["old", "u1", "a1"])
    }

    @Test func aSendThatWasNotDeliveredSitsWhereItWasSentNotAfterTheReply() async {
        let (b, a, _, key) = await broker([host("old", .assistant, "earlier", at: -60)])
        await a.setSendResult(.refused(reason: "busy"))
        await b.send("try this", to: key)
        await a.setTranscript([host("old", .assistant, "earlier", at: -60), host("a1", .assistant, "later reply", at: 20)])
        await b.refreshTranscript()
        let shown = await b.messages(for: key)
        #expect(shown.map(\.text) == ["earlier", "try this", "later reply"])
    }

    @Test func aFailedSendLingersForTheFixThenGoes() async {
        let (b, a, clock, key) = await broker([])
        await a.setSendResult(.refused(reason: "busy"))
        await b.send("again", to: key)
        clock.advance(Broker.settleAfter + 1)
        #expect(await b.messages(for: key).count == 1)
        clock.advance(Broker.failureLinger)
        #expect(await b.messages(for: key).isEmpty)
    }

    @Test func aCachedCopyDoesNotCarryASendAfterTheStaleReply() async {
        let cache = EncryptedCache(configuration: .init(directory: tempDirectory()), keyStore: MemoryKeyStore())
        let s = makeSession("c1", state: .finished)
        let a = FakeAdapter(sessions: [s])
        await a.setTranscript([host("a0", .assistant, "cached reply", at: -30)])
        let first = Broker(adapters: [a], clock: FakeClock(start: t0), cache: cache)
        await first.refresh()
        await first.setFocused(s.key)
        await first.refreshTranscript()

        let clock = FakeClock(start: t0)
        let b = Broker(adapters: [a], clock: clock, cache: cache)
        await b.restoreFromCache()
        await b.refresh()
        await b.send("sent just now", to: s.key)
        // Brand new: drawn, so the person sees what they sent.
        #expect(await b.messages(for: s.key).map(\.text) == ["cached reply", "sent just now"])
        // Before any live read, it is not carried after a copy that may be stale.
        clock.advance(10)
        #expect(await b.messages(for: s.key).map(\.text) == ["cached reply"])
        await b.setFocused(s.key)
        await b.refreshTranscript()
        #expect(await b.messages(for: s.key).count == 2)
    }
}

@Suite("Sent-text matching")
struct SentTextMatchTests {

}

@Suite("Daemon paging and answers")
struct DaemonPagingTests {
    let base = URL(string: "http://127.0.0.1:8477")!

}
