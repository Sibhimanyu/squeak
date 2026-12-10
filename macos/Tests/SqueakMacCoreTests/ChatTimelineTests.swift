import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Chat timeline")
struct ChatTimelineTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    typealias R = ChatTimeline.Row

    func user(_ id: String, _ state: MessageState?, ago: TimeInterval = 5) -> ChatMessage {
        ChatMessage(id: id, role: .user, text: "do it", at: now.addingTimeInterval(-ago), state: state)
    }
    func agent(_ id: String, ago: TimeInterval = 600) -> ChatMessage {
        ChatMessage(id: id, role: .assistant, text: "done", at: now.addingTimeInterval(-ago))
    }
    func step(_ text: String) -> ActivityStep { ActivityStep(kind: "tool", text: text) }

    @Test func sendShowsYourMessageAndStartingImmediately() {
        let me = user("local-1", .pending)
        let rows = ChatTimeline.rows(messages: [agent("a"), me], state: .finished, activity: [], now: now)
        #expect(rows == [.message(agent("a"), muted: true), .message(me, muted: false), .working(label: "Starting…")])
    }

    @Test func liveStepReplacesStarting() {
        let me = user("u", .confirmed)
        let rows = ChatTimeline.rows(messages: [agent("a"), me], state: .working, activity: [step("Read src/a.ts"), step("Run npm test")], now: now)
        #expect(rows.last == .working(label: "Running tests…"))
        let reading = ChatTimeline.rows(messages: [me], state: .working, activity: [step("Read src/a.ts")], now: now)
        #expect(reading.last == .working(label: "Reading code…"))
    }

    @Test func failedSendShowsNoWorkingRow() {
        for state in [MessageState.refused(reason: "busy"), .notSent(reason: "offline")] {
            let me = user("u", state)
            #expect(ChatTimeline.rows(messages: [agent("a"), me], state: .finished, activity: [], now: now)
                == [.message(agent("a"), muted: false), .message(me, muted: false)])
        }
    }

    @Test func staleUnansweredSendDoesNotSpinForever() {
        let old = user("u", .confirmed, ago: 3600)
        #expect(!ChatTimeline.isWorking(messages: [agent("a"), old], state: .idle, now: now))
        #expect(!ChatTimeline.isWorking(messages: [agent("a"), user("u", .pending)], state: .blocked, now: now))
    }
}

@Suite("Sent message looks")
struct SentBubbleTests {
    func msg(_ state: MessageState?) -> ChatMessage { ChatMessage(id: "u", role: .user, text: "go", state: state) }

    @Test func sendingThenTakenThenFailedIsVisualOnly() {
        // sending: reduced opacity, no words anywhere
        for s in [MessageState.pending, .accepted(via: "native", delivery: .sent), .uncertain(reason: "x")] {
            #expect(SentBubble.look(msg(s)) == .sending)
        }
        #expect(SentBubble.opacity(.sending) == 0.55)
        // taken in by the agent (the host transcript shows it): full opacity, a quick fade in the view
        #expect(SentBubble.look(msg(.confirmed)) == .taken)
        #expect(SentBubble.look(msg(nil)) == .taken)
        #expect(SentBubble.opacity(.taken) == 1)
        // failed: outline + Retry, and the reason is kept only for a tooltip
        #expect(SentBubble.look(msg(.refused(reason: "busy"))) == .failed)
        #expect(SentBubble.look(msg(.notSent(reason: "offline"))) == .failed)
        #expect(msg(.notSent(reason: "offline")).failureReason == "offline")
        #expect(msg(.confirmed).failureReason == nil)
    }

    @Test func theLifecycleMovesForwardOnly() {
        var m = msg(.pending)
        #expect(SentBubble.look(m) == .sending)
        m.state = .accepted(via: "native", delivery: .sent)
        #expect(SentBubble.look(m) == .sending)
        m.state = .confirmed
        #expect(SentBubble.look(m) == .taken)
    }

    private let jumpRows = [ChatTurnJump.Row(id: "k1", turnId: "t1"), ChatTurnJump.Row(id: "k2", turnId: "t2"), ChatTurnJump.Row(id: "press-3", turnId: nil)]

    @Test func theTurnIsFoundByTheHostsIdWhateverKeyItsRowHas() {
        #expect(ChatTurnJump.rowId(turnId: "t2", among: jumpRows) == "k2")
        #expect(ChatTurnJump.rowId(turnId: "press-3", among: jumpRows) == "press-3")
        #expect(ChatTurnJump.rowId(turnId: "t99", among: jumpRows) == nil)
    }

    @Test func onlyATurnTargetAsksForAPlaceAndTheSameTurnTwiceIsANewRequest() throws {
        #expect(ChatTurnJump.request(for: .duck("s1"), chat: "c", previous: nil) == nil)
        let first = try #require(ChatTurnJump.request(for: .turn(duck: "s1", turnId: "t2"), chat: "c", previous: nil))
        let second = try #require(ChatTurnJump.request(for: .turn(duck: "s1", turnId: "t2"), chat: "c", previous: first))
        #expect(first != second && second.token == first.token + 1)
    }
}
