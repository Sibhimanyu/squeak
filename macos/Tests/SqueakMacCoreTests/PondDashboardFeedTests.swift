import Foundation
import Testing
@testable import SqueakMacCore

/// The Pond Dashboard v2 (mock pond-dashboard-v2): header chip, summary and button rule, the ⋯ menu per role, which blocks draw
/// and in what order, the feed's rows, the rail and the quiet state. The view only draws these.
@Suite struct PondDashboardFeedTests {
    private let now = Date(timeIntervalSince1970: 1_000_000)
    private func ms(_ ago: TimeInterval) -> Int64 { Int64((now.timeIntervalSince1970 - ago) * 1000) }

    // MARK: Header

    // MARK: Menu

    private func endOffer(_ kind: PondEndKind, menu: String, blocked: String? = nil) -> PondEndOffer {
        PondEndOffer(primary: kind, words: PondEndWords(menu: menu, title: "t", message: "m", button: "b"), blockedBy: blocked)
    }

    @Test func ownerMenuHasEverythingAndTheDaemonsEndWordInRed() {
        let h = PondDashboardHeader.make(.init(role: .owner, plainFolder: true, endOffer: endOffer(.delete, menu: "Delete Pond\u{2026}"), hidden: false).asDaemon())
        #expect(h.menu.map(\.item) == [.rename, .changeIcon, .invite, .putOnGitHub, .settings, .notebook, .hide, .delete])
        let end = h.menu.last
        #expect(end?.title == "Delete Pond\u{2026}" && end?.destructive == true && end?.dividerBefore == true && end?.disabledReason == nil)
        #expect(h.menu.dropLast().allSatisfy { !$0.destructive && !$0.dividerBefore })
    }

    @Test func theEndItemIsClosedOnlyByTheDaemonsBlockedByAndNeverByCanWrite() {
        let blocked = PondDashboardHeader.make(.init(
            role: .member, isRemote: true, canWrite: false, endOffer: endOffer(.leave, menu: "Leave Pond\u{2026}", blocked: "Squeak can\u{2019}t reach the cloud.")).asDaemon())
        #expect(blocked.menu.last?.disabledReason == "Squeak can\u{2019}t reach the cloud.")
        let offline = PondDashboardHeader.make(.init(role: .member, isRemote: true, canWrite: false, endOffer: endOffer(.leave, menu: "Leave Pond\u{2026}")).asDaemon())
        #expect(offline.menu.last?.disabledReason == nil)
    }

    @Test func noMenuHoldsAnItemItsRoleCannotUse() {
        for role in [PondRole.member, .viewer] {
            let items = PondDashboardHeader.make(.init(role: role, plainFolder: true, isRemote: true, hidden: false).asDaemon()).menu.map(\.item)
            #expect(!items.contains(.rename) && !items.contains(.changeIcon) && !items.contains(.invite) && !items.contains(.putOnGitHub) && !items.contains(.delete))
            #expect(items.contains(.leave))
        }
    }

    // MARK: Blocks and layout

    // MARK: Working now

    private func working(_ id: String, title: String = "Chat", heading: String? = nil, at: TimeInterval = 1, local: SessionKey? = nil, duck: String? = nil) -> PondChatRow {
        var r = PondChatRow(id: id, title: title, agent: nil, state: .working, mark: nil, lastAt: Date(timeIntervalSince1970: at), local: local, pondThread: nil, people: [])
        r.heading = heading; r.duckId = duck; r.isOpen = true
        return r
    }

    // MARK: Recently done

    private func post(_ seq: Int, _ text: String, kind: RoomPostKind = .done, level: RoomLevel = .room, agoSeconds: TimeInterval = 60, duck: String? = "d1") -> RoomPost {
        RoomPost(seq: seq, id: "p\(seq)", author: RoomAuthor(kind: duck == nil ? .person : .agent, id: duck, name: duck == nil ? "Asha" : "Bram"), kind: kind, level: level, text: text, at: ms(agoSeconds))
    }

    @Test func recentlyDoneIsRoomLevelDonePostsNewestFirstCappedAtFive() {
        var posts = (1...7).map { post($0, "Done \($0)", agoSeconds: Double($0) * 100) }
        posts += [post(20, "chat", kind: .message), post(21, "agents", level: .agents), post(22, "  "), post(23, "working", kind: .working)]
        let rows = PondRecentlyDone.build(posts)
        #expect(rows.map(\.headline) == ["Done 1", "Done 2", "Done 3", "Done 4", "Done 5"])
        #expect(PondRecentlyDone.build([]).isEmpty)
    }

    @Test func doneThisWeekCountsRoomDonePostsInTheLastSevenDays() {
        let posts = [post(1, "a", agoSeconds: 3600), post(2, "b", agoSeconds: 6 * 86_400), post(3, "c", agoSeconds: 8 * 86_400),
                     post(4, "d", kind: .message), post(5, "e", level: .agents)]
        #expect(PondRecentlyDone.countThisWeek(posts, now: now) == 2)
    }

    // MARK: Streams rail

    // MARK: People rail

    // MARK: Quiet state

}
