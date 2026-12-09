import Foundation
import Testing
@testable import SqueakMacCore

private let t0 = Date(timeIntervalSince1970: 1_800_000_000)
private func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }
private func key(_ id: String = "a") -> SessionKey { SessionKey(provider: "conductor", hostSessionId: id) }

private func msg(_ id: String, _ role: MessageRole, _ s: TimeInterval?, turn: String? = nil, text: String? = nil) -> ChatMessage {
    ChatMessage(id: id, role: role, text: text ?? "text \(id)", at: s.map(at), turnId: turn)
}

private func anchor(_ s: TimeInterval?, message: String? = nil, turn: String? = nil, id: String = "e1") -> NotificationAnchor {
    NotificationAnchor(eventId: id, kind: .finished, at: s.map(at), messageId: message, turnId: turn)
}

@Suite struct NotificationContextResolveTests {
    private let transcript = [
        msg("u1", .user, 0), msg("a1", .assistant, 10), msg("u2", .user, 100), msg("a2", .assistant, 110),
    ]

    @Test func anOldNotificationShowsItsOwnReplyNotTheNewerOne() {
        let c = NotificationContextPolicy.resolve(messages: transcript, anchor: anchor(12, message: "a1"))
        #expect(c.confidence == .exact)
        #expect(c.response?.id == "a1")
        #expect(c.request?.id == "u1") // the request that prompted it, not the later one
        #expect(c.note == nil)
    }

    @Test func aTurnIdentityIsExactToo() {
        let msgs = [msg("u1", .user, 0, turn: "t1"), msg("a1", .assistant, 5, turn: "t1"), msg("u2", .user, 50, turn: "t2"), msg("a2", .assistant, 60, turn: "t2")]
        let c = NotificationContextPolicy.resolve(messages: msgs, anchor: anchor(nil, turn: "t1"))
        #expect(c.confidence == .exact)
        #expect(c.response?.id == "a1")
    }

    @Test func aMissingMessageFallsBackToTimeNotToTheLatest() {
        let c = NotificationContextPolicy.resolve(messages: transcript, anchor: anchor(15, message: "gone"))
        #expect(c.response?.id == "a1")
        #expect(c.confidence == .atOrBeforeEvent)
    }

    @Test func aRequestWithNoReplyBeforeTheEventDoesNotBorrowThePreviousTurnsReply() {
        let msgs = [msg("u1", .user, 0), msg("a1", .assistant, 10), msg("u2", .user, 20)]
        let c = NotificationContextPolicy.resolve(messages: msgs, anchor: anchor(30))
        #expect(c.confidence == .unavailable)
        #expect(c.response == nil)
    }

}

@Suite struct NotificationAnchorCaptureTests {
    private func event(at s: TimeInterval) -> NotificationEvent {
        NotificationEvent(key: key(), kind: .finished, title: "Squeak", body: "done", id: "ev", at: at(s))
    }

    @Test func aStalePreviousReplyIsNotPinnedWhenANewerRequestHasNone() {
        let msgs = [msg("u1", .user, 0), msg("a1", .assistant, 10), msg("u2", .user, 20)]
        let a = NotificationContextPolicy.anchorNow(event: event(at: 30), messages: msgs, now: at(31))
        #expect(a != nil)
        #expect(a?.messageId == nil)
        #expect(a?.at == at(30)) // the time-only anchor survives
    }

}

@Suite struct NotificationContextMergeTests {

    @Test func theLiveReadWinsOnASharedId() {
        let cached = [msg("a", .assistant, 10, text: "old text")]
        let live = [msg("a", .assistant, 10, text: "new text")]
        #expect(NotificationContextPolicy.merge(cached: cached, live: live).first?.text == "new text")
    }

}

@Suite struct NotificationAnchorTests {

}

@Suite struct ContextGateAndUnreadTests {

    @Test func anEventStaysUnreadUntilItsContentIsDisplayed() {
        var u = UnreadTracker()
        let first = u.note(key(), id: "e1", at: at(10))
        let again = u.note(key(), id: "e1", at: at(10))
        #expect(first)
        #expect(!again)
        #expect(u.hasUnread(key()))
        #expect(!u.hasUnread(key("other")))
        u.markRead(key(), through: at(10))
        #expect(!u.hasUnread(key()))
        let afterRead = u.note(key(), id: "e1", at: at(10))
        #expect(!afterRead) // already read: not announced again
    }

    @Test func aLaterUpdateIsNotClearedByAnEarlierDisplay() {
        var u = UnreadTracker()
        u.note(key(), id: "e1", at: at(10))
        u.note(key(), id: "e2", at: at(50))
        u.markRead(key(), through: at(20))
        #expect(u.hasUnread(key()))
        u.markRead(eventId: "e2")
        #expect(!u.hasUnread(key()))
    }

}

@Suite struct BrokerContextTests {

}
