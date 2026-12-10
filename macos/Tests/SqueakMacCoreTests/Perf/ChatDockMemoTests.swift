import Foundation
import Testing

@testable import SqueakMacCore

// Phase B2 lane B: the chat page reads the dock from several views and several times a pass. `ChatDockMemo` resolves it once
// per distinct set of inputs; these tests count recomputes for a scripted run of activity events (the headless stand-in for
// "body passes"), and pin the narrow rules the composer reads to the full `resolve`.

private func steps(_ n: Int) -> [ActivityStep] { (0..<n).map { ActivityStep(kind: "tool", text: "Run step \($0)", toolId: "t\($0)") } }

private func resolve(_ memo: ChatDockMemo, messages: [ChatMessage], activity: [ActivityStep], state: SessionState = .working) -> ChatDock.Resolved {
    memo.resolve(
        drawnState: state, messages: messages, awaitingApproval: false, backgroundCount: 0, backgroundWaiting: false, hostStatus: "working",
        hostBackgroundCount: nil, optimistic: false, hostOwnsState: true, hasStopRoute: true, activity: activity, model: "Opus 5.5",
        ducklings: nil, turnOpen: false, chatStatus: ChatStatus(working: true, busy: true, recent: false))
}

@Suite struct ChatDockMemoTests {
    private let messages = (0..<200).map { ChatMessage(id: "m\($0)", role: $0 % 2 == 0 ? .user : .assistant, text: "message \($0)") }

    /// Six reads per body pass (the old `dock` property's read sites) over 100 activity events: one compute per event, not six.
    @Test func hundredActivityEventsComputeOncePerEvent() {
        let memo = ChatDockMemo()
        var naive = 0
        for event in 1...100 {
            let a = steps(event)
            for _ in 0..<6 {
                _ = resolve(memo, messages: messages, activity: a)
                naive += 1
            }
        }
        #expect(naive == 600)
        #expect(memo.computeCount == 100)
        #expect(memo.hitCount == 500)
    }

    @Test func memoEqualsResolve() {
        let a = steps(5)
        let memo = ChatDockMemo()
        let viaMemo = resolve(memo, messages: messages, activity: a)
        let direct = ChatDock.resolve(
            drawnState: .working, messages: messages, awaitingApproval: false, backgroundCount: 0, backgroundWaiting: false,
            hostStatus: "working", hostBackgroundCount: nil, optimistic: false, hostOwnsState: true, hasStopRoute: true, activity: a,
            model: "Opus 5.5", ducklings: nil, turnOpen: false, chatStatus: ChatStatus(working: true, busy: true, recent: false))
        #expect(viaMemo == direct)
    }

}
