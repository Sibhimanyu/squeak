import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Chat feedback")
struct ChatFeedbackTests {
    // MARK: Indicator

    // MARK: Local echo

    @Test func localEchoShowsAtOnceAndMergesWhenTheHostShowsIt() async {
        let s = makeSession("n1", provider: "claude-squeak")
        let a = FakeAdapter(sessions: [s])
        let clock = FakeClock()
        let broker = Broker(adapters: [a], clock: clock)
        await broker.refresh()
        await broker.setFocused(s.key)
        let id = UUID()
        _ = await broker.send("hello there", to: s.key, clientId: id)
        let echo = await broker.messages(for: s.key)
        #expect(echo.count == 1 && echo[0].role == .user && echo[0].text == "hello there")
        // The row is an optimistic working state until the host answers.
        #expect(ChatTimeline.isWorking(messages: echo, state: .idle, now: clock.now()))

        await a.setTranscript([ChatMessage(id: "h1", role: .user, text: "hello there", at: clock.now(), turnId: "T1")])
        await broker.refreshTranscript()
        let merged = await broker.messages(for: s.key)
        #expect(merged.map(\.id) == ["h1"])
        #expect(merged[0].state == .confirmed && merged[0].clientId == id)
    }

    // MARK: Live step

    private func streamStart(_ block: [String: NativeJSON]) -> NativeEvent {
        .delta(.object(["type": .string("stream_event"),
                        "event": .object(["type": .string("content_block_start"), "content_block": .object(block)])]))
    }

    @Test func aThinkingOrToolStartIsALiveStepBeforeAnyRow() {
        var live = NativeLiveState()
        _ = live.apply(.status("working"))
        #expect(live.liveStep?.kind == "thinking")
        _ = live.apply(streamStart(["type": .string("thinking")]))
        #expect(live.liveStep == ActivityStep(kind: "thinking", text: "Thinking…"))
        _ = live.apply(streamStart(["type": .string("tool_use"), "id": .string("t1"), "name": .string("Agent")]))
        #expect(live.liveStep?.kind == "tool" && live.liveStep?.toolId == "t1")
        let row = NativeMessage(seq: 5, role: "agent", kind: "assistant", payload: .object([:]), createdAt: Date())
        _ = live.apply(.message(row))
        #expect(live.liveStep == nil)
        _ = live.apply(streamStart(["type": .string("thinking")]))
        _ = live.apply(.status("idle"))
        #expect(live.liveStep == nil)
    }

    @Test func withLiveShowsTheLiveStepOnlyWhileItIsNotInTheFeedYet() {
        let tool = ActivityStep(kind: "tool", text: "Starting a duckling", toolId: "t1")
        let persisted = [ActivityStep(kind: "tool", text: "Start restyle", toolId: "t1")]
        #expect(NativeLiveState.withLive([], live: tool, working: true) == [tool])
        #expect(NativeLiveState.withLive(persisted, live: tool, working: true) == persisted)
        #expect(NativeLiveState.withLive([], live: tool, working: false).isEmpty)
    }

    // MARK: Requests

    @Test func resetAndReconnectClearStaleRequests() {
        var live = NativeLiveState()
        let old = NativeRequest(id: "old", kind: "tool", payload: .null, createdAt: Date(timeIntervalSince1970: 100))
        _ = live.apply(.request(old))
        #expect(live.requests.count == 1)
        #expect(live.apply(.connected) == .refetch)
        #expect(live.requests.isEmpty)
        _ = live.apply(.request(old))
        _ = live.apply(.reset(lastSeq: 0, prunedThrough: 0))
        #expect(live.requests.isEmpty)
    }

    @Test func newestRequestWinsAndRefetchWhenStatusNeedsYouWithNoCard() {
        let a = NativeRequest(id: "a", kind: "tool", payload: .null, createdAt: Date(timeIntervalSince1970: 10))
        let b = NativeRequest(id: "b", kind: "tool", payload: .null, createdAt: Date(timeIntervalSince1970: 20))
        let c = NativeRequest(id: "c", kind: "tool", payload: .null)
        #expect(NativeCards.newest(of: [b, a])?.id == "b")
        #expect(NativeCards.newest(of: [a, b, c])?.id == "c")
        #expect(NativeLiveState.needsRequestRefetch(status: "awaiting_approval", hasCard: false))
        #expect(NativeLiveState.needsRequestRefetch(status: "awaiting_plan", hasCard: false))
        #expect(!NativeLiveState.needsRequestRefetch(status: "awaiting_approval", hasCard: true))
        #expect(!NativeLiveState.needsRequestRefetch(status: "working", hasCard: false))
        var live = NativeLiveState()
        live.replaceRequests([a, b])
        #expect(live.requests.map(\.id) == ["a", "b"])
    }

    // MARK: Rows once

    // MARK: Coalescing

    // MARK: Grouping


    // MARK: Errors

    @Test func hostErrorsNeverReadInternalError() {
        #expect(ChatErrorText.hostSentence(status: 500, message: "internal error") == ChatErrorText.generic)
        #expect(ChatErrorText.hostSentence(status: 500, message: nil) == ChatErrorText.generic)
        #expect(ChatErrorText.hostSentence(status: 500, message: "Error: Internal Server Exception at x") == ChatErrorText.generic)
        #expect(ChatErrorText.hostSentence(status: 409, message: "can't steer") == "can't steer")
        #expect(NativeHostError.http(500, "internal error").reason == ChatErrorText.generic)
        #expect(NativeHostError.http(409, "turn that asked is gone").reason == "turn that asked is gone")
    }

    // MARK: Host fields

}
