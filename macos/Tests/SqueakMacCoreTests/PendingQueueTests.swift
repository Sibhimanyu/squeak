import Foundation
import Testing
@testable import SqueakMacCore

struct PendingQueueTests {
    let t0 = Date(timeIntervalSince1970: 1_000)

    func item(_ text: String, baseline: Set<String> = [], at: Date? = nil, accepted: Bool = false) -> PendingQueueItem {
        PendingQueueItem(id: "p-\(text)", text: text, sentAt: at ?? t0, baseline: baseline, accepted: accepted)
    }

    @Test func aPolledMessageWithTheSameTextReplacesThePendingOne() {
        let r = PendingQueue.reconcile(pending: [item("fix it")], polled: [QueuedMessage(id: "m1", text: " fix  it ")], now: t0)
        #expect(r.pending.isEmpty)
        #expect(r.matched == ["m1"])
    }

    @Test func aMessageAlreadyQueuedBeforeTheSendIsNotTheMatch() {
        let polled = [QueuedMessage(id: "old", text: "go"), QueuedMessage(id: "new", text: "go")]
        let r = PendingQueue.reconcile(pending: [item("go", baseline: ["old"])], polled: polled, now: t0)
        #expect(r.matched == ["new"])
    }

    @Test func twoIdenticalSendsClaimTwoMessagesOnce() {
        let a = item("go", at: t0), b = PendingQueueItem(id: "p2", text: "go", sentAt: t0 + 1, baseline: [])
        let r = PendingQueue.reconcile(pending: [b, a], polled: [QueuedMessage(id: "m1", text: "go")], now: t0 + 2)
        #expect(r.matched == ["m1"])
        #expect(r.pending.map(\.id) == ["p2"])
    }

    @Test func failedItemsStayForTheirRetryOrEdit() {
        var f = item("go"); f.state = .failed(reason: "no")
        let r = PendingQueue.reconcile(pending: [f], polled: [QueuedMessage(id: "m", text: "go")], now: t0 + 500)
        #expect(r.pending == [f])
        #expect(r.matched.isEmpty)
    }

}

@Suite("Queued cards: sender and who may act (21.12a)")
struct QueuedCardSenderTests {
    func decode(_ json: String) throws -> NativePendingItem {
        try JSONDecoder().decode(NativePendingItem.self, from: Data(json.utf8))
    }

    @Test func aRefusalHidesThatCardsControlsAndTheyStayHiddenThroughUpdates() throws {
        var s = NativePendingStack()
        let a = try decode(#"{"id":"a","text":"x","author":{"name":"Asha"}}"#), b = try decode(#"{"id":"b","text":"y","author":{"name":"Ravi"}}"#)
        s.apply(.snapshot([a, b]))
        s.hideControls(id: "a")
        #expect(s.stackCards.map(\.showsControls) == [false, true])
        s.apply(.update(a))
        s.apply(.snapshot([a, b]))
        #expect(s.stackCards.map(\.showsControls) == [false, true])
        #expect(!s.mayAct(on: "a") && s.mayAct(on: "b"))
        s.apply(.remove(id: "a", consumed: false, seq: nil))
        s.apply(.add(a))
        #expect(s.stackCards.first { $0.id == "a" }?.showsControls == true) // a new row under a reused id is a new card
        s.hideControls(id: "b")
        s.reset()
        s.apply(.add(b))
        #expect(s.stackCards.first?.showsControls == true)
    }

}
