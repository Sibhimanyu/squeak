import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Ordering")
struct OrderingTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    @Test func groupsActiveThenRecentByTheDaemonsFlags() {
        let working = makeSession("w", state: .working, at: now.addingTimeInterval(-30)).saying(.workingNow)
        let blocked = makeSession("b", state: .blocked, at: now.addingTimeInterval(-10)).saying(.needs(.question))
        let freshFinish = makeSession("f", state: .finished, at: now.addingTimeInterval(-300)).saying(.quiet)
        let oldFinish = makeSession("of", state: .finished, at: now.addingTimeInterval(-25 * 3600)).saying(ChatStatus(working: false, busy: false, recent: false))
        let unknownTime = makeSession("u", state: .idle, at: nil).saying(ChatStatus(working: false, busy: false, recent: false))
        let unruled = makeSession("old", state: .working, at: now).saying(.unruled)

        let o = SessionOrdering.order([unknownTime, oldFinish, freshFinish, working, blocked, unruled])
        #expect(o.active.map(\.key.hostSessionId) == ["b", "w", "f"])
        // Newest first; unknown time last; a row with no `chatStatus` is not active.
        #expect(o.recent.map(\.key.hostSessionId) == ["old", "of", "u"])
        #expect(o.flattened.count == 6)
    }

}

@Suite("Search")
struct SearchTests {
    @Test func searchesTitlesAndMessagesIgnoringCaseAndDiacritics() {
        let s1 = makeSession("1", title: "Café menu redesign")
        let s2 = makeSession("2", title: "Unrelated")
        let s3 = makeSession("3", title: "Another")
        let index = SearchIndex(sessions: [s2, s1, s3], messages: [
            s2.key: [ChatMessage(id: "m", role: .assistant, text: "We should rename the CAFE sign")],
            s3.key: [ChatMessage(id: "m", role: .user, text: "nothing relevant")],
        ])
        let hits = index.search("cafe")
        #expect(hits.map(\.key) == [s1.key, s2.key]) // title match first
        #expect(hits[0].titleMatch && !hits[1].titleMatch)
        #expect(hits[1].messageId == "m" && hits[1].snippet?.contains("CAFE") == true)
        #expect(index.search("CAFÉ MENU").map(\.key) == [s1.key])
        #expect(index.search("   ").isEmpty)
        #expect(index.search("zzz").isEmpty)
    }

    @Test func allTermsMustMatchAcrossTitleAndMessages() {
        let s = makeSession("1", title: "Harbor")
        let index = SearchIndex(sessions: [s], messages: [s.key: [ChatMessage(id: "m", role: .user, text: "lighthouse repairs")]])
        #expect(index.search("harbor lighthouse").count == 1)
        #expect(index.search("harbor volcano").isEmpty)
    }
}

@Suite("Notifications")
struct NotificationTests {
    @Test func squeakCatalogEndsOptimisticWorkWithoutAStream() {
        let sent = Date(timeIntervalSince1970: 1_800_000_000)
        var w = OptimisticWork()
        w.begin(at: sent.addingTimeInterval(0), baselineSeq: 5)
        // An older idle before the turn started does not end it.
        w.observe(catalog: .finished, turnEndedAt: sent.addingTimeInterval(-60))
        #expect(w.resolve(host: .finished, now: sent.addingTimeInterval(1)) == .working)
        // The host ended a turn after the send: the row flips without the chat ever being streamed.
        w.observe(catalog: .finished, turnEndedAt: sent.addingTimeInterval(20))
        #expect(w.resolve(host: .finished, now: sent.addingTimeInterval(21)) == .finished)
    }

    @Test func aFinishedSqueakChatWithHelpersRunningRowsAsWorking() {
        var running = makeSession("a", provider: "claude-squeak", state: .finished)
        running.backgroundCount = 1
        #expect(SessionGrouping.kind(of: running, now: Date()) == .working)
    }

    private func key(_ id: String) -> SessionKey { makeSession(id, state: .working).key }

    @Test func aNotificationResponseOpensItsChatUnlessDismissedOrMalformed() {
        let raw = key("a").stringValue
        #expect(NotificationRouting.sessionToOpen(dismissed: false, session: raw) == key("a"))
        #expect(NotificationRouting.sessionToOpen(dismissed: true, session: raw) == nil)
        #expect(NotificationRouting.sessionToOpen(dismissed: false, session: "not a key") == nil)
        #expect(NotificationRouting.sessionToOpen(dismissed: false, session: nil) == nil)
    }
}

@Suite struct NotificationActivationTests {
    private func key(_ id: String) -> SessionKey { SessionKey(provider: "conductor", hostSessionId: id) }

}

@Suite("Notification text")
struct NotificationTextTests {
    func event(_ kind: NotificationKind, body: String = "x finished", detail: String? = nil) -> NotificationEvent {
        NotificationEvent(key: SessionKey(provider: "claude-squeak", workspaceId: nil, hostSessionId: "a"), kind: kind, title: "Squeak", body: body, detail: detail, label: "Fix login")
    }

}
