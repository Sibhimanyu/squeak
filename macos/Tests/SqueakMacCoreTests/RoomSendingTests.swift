import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RoomSendingTests {
    // pending, failed, age (s), ownerReachable, member -> state
    private let table: [(Bool, Bool, Double, Bool, Bool, RoomSendState)] = [
        (false, false, 0, true, false, .sent),
        (false, false, 500, false, true, .sent),
        (true, false, 0, true, false, .sending),
        (true, false, 500, true, false, .sending),
        (true, false, 500, false, false, .sending),  // an Owner's own message never waits on the Owner
        (true, false, 1, true, true, .sending),
        (true, false, 59, true, true, .sending),
        (true, false, 60, true, true, .waitingForOwner),
        (true, false, 0, false, true, .waitingForOwner),
        (true, false, 1000, false, true, .waitingForOwner),
        (true, true, 0, true, true, .failed),
        (true, true, 100, false, true, .failed),
        (true, true, 0, true, false, .failed),
        (false, true, 0, true, false, .failed),
    ]

    @Test func decisionTable() {
        for (p, f, age, reach, member, want) in table {
            #expect(RoomSending.decide(pending: p, failed: f, ageSeconds: age, ownerReachable: reach, member: member) == want,
                    "pending \(p) failed \(f) age \(age) reachable \(reach) member \(member)")
        }
    }

    @Test func wordsNameTheOwnersMac() {
        #expect(RoomSending.words(.sent, ownerName: "Sibhi") == nil)
        #expect(RoomSending.words(.sending, ownerName: nil) == "Sending\u{2026}")
        #expect(RoomSending.words(.failed, ownerName: nil) == "Not sent")
        #expect(RoomSending.words(.waitingForOwner, ownerName: "Sibhi") == "Waiting for Sibhi\u{2019}s Mac")
        #expect(RoomSending.words(.waitingForOwner, ownerName: " ") == "Waiting for the Owner\u{2019}s Mac")
        #expect(RoomSending.minFontSize >= 12)
    }

    @Test func jumpPlanTable() {
        #expect(RoomJump.plan(atBottom: true, unseen: 0) == nil)
        #expect(RoomJump.plan(atBottom: true, unseen: 5) == nil)
        #expect(RoomJump.plan(atBottom: false, unseen: 0) == .init(label: "Jump to latest", count: 0))
        #expect(RoomJump.plan(atBottom: false, unseen: -2) == .init(label: "Jump to latest", count: 0))
        #expect(RoomJump.plan(atBottom: false, unseen: 1) == .init(label: "1 new message", count: 1))
        #expect(RoomJump.plan(atBottom: false, unseen: 3) == .init(label: "3 new messages", count: 3))
        #expect(RoomJump.arrived(old: 4, new: 7) == 3)
        #expect(RoomJump.arrived(old: 7, new: 4) == 0)
    }

    @Test func unreadDividerKeepsItsContrastInLightAndDark() {
        for dark in [false, true] {
            let c = PondTint.RGB(hex: RoomUnreadStyle.hex(dark: dark))
            let grounds = dark ? [Tokens.Dark.bg, Tokens.Dark.surface, Tokens.Dark.surfaceRaised] : [Tokens.Light.bg, Tokens.Light.surface, Tokens.Light.surfaceRaised]
            for g in grounds {
                let ratio = PondTint.contrast(c, PondTint.RGB(hex: g))
                #expect(ratio >= RoomUnreadStyle.minTextContrast, "text \(dark ? "dark" : "light") on \(String(g, radix: 16)): \(ratio)")
                #expect(ratio >= RoomUnreadStyle.minLineContrast)
            }
        }
    }

    private func person(_ seq: Int, _ text: String, at: Int64) -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: .person, name: "You"), kind: .message, level: .room, text: text, attachments: [], at: at)
    }

    @Test func retryAfterTheFirstSendArrivedResendsNothing() {
        var feed = RoomFeed(); feed.apply(page: RoomPage(posts: [], latestSeq: 0))
        let id = feed.addPending(text: "hello", level: .room, author: RoomAuthor(kind: .person, name: "You"), at: 10_000)
        feed.markFailed(pendingId: id)
        _ = feed.receive(person(1, "hello", at: 10_500))
        // The stream's copy lands on the failed row itself: it reads as sent, no second row.
        #expect(feed.pendingRow(id)?.failed == false)
        #expect(feed.pendingRow(id)?.pending == false)
        #expect(feed.rows.count == 1)
    }

    @Test func adoptArrivedDropsAFailedRowWhoseCopyIsAlreadyThere() {
        var feed = RoomFeed(); feed.apply(page: RoomPage(posts: [], latestSeq: 0))
        _ = feed.receive(person(1, "hello", at: 10_500))
        let id = feed.addPending(text: "hello", level: .room, author: RoomAuthor(kind: .person, name: "You"), at: 10_000)
        feed.markFailed(pendingId: id)
        let adopted = feed.adoptArrived(pendingId: id)
        #expect(adopted)
        #expect(feed.rows.count == 1)
    }

    @Test func adoptArrivedLeavesAGenuinelyFailedRowForRetry() {
        var feed = RoomFeed(); feed.apply(page: RoomPage(posts: [], latestSeq: 0))
        _ = feed.receive(person(1, "something else", at: 10_500))
        _ = feed.receive(person(2, "hello", at: 1_000))  // older than the pending one: a different message
        let id = feed.addPending(text: "hello", level: .room, author: RoomAuthor(kind: .person, name: "You"), at: 10_000)
        feed.markFailed(pendingId: id)
        let adopted = feed.adoptArrived(pendingId: id)
        #expect(!adopted)
        #expect(feed.pendingRow(id)?.failed == true)
    }
}
