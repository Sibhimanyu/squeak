import Foundation
import Testing

@testable import SqueakMacCore

// Spec 17.5. The fixture (Fixtures/room-cards/posts.json) is the shape the daemon serves in `RoomPost.card` while the
// `roomCards` flag is on: one full card, one old prose post (no `card`), one card with a status this Mac does not know.
@Suite("Room cards")
struct RoomCardTests {
    private func posts() throws -> [RoomPost] {
        let url = try #require(Bundle.module.url(forResource: "posts", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode([RoomPost].self, from: Data(contentsOf: url))
    }

    private func parts(_ posts: [RoomPost]) -> [[RoomPart]] {
        var f = RoomFeed()
        f.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, threads: [], turns: nil, tasks: nil))
        let cal = Calendar(identifier: .gregorian)
        let items = RoomMessages.build(feed: f, now: Date(timeIntervalSince1970: 1_780_000_300), calendar: cal)
        return items.compactMap { if case .group(let g) = $0 { g } else { nil } }.flatMap(\.messages).map(\.parts)
    }

    @Test func aPostWithACardDecodesIt() throws {
        let card = try #require(try posts()[0].card)
        #expect(card.headline == "Greenroom 1.11.0 is out")
        #expect(card.status == .ready && !card.status.waitsOnYou)
        #expect(card.points.count == 4)
        #expect(card.forYou == "Update from the app, or download from the website.")
        #expect(card.details == "The longer write-up.")
    }

    @Test func aPostWithoutOneHasNone() throws {
        #expect(try posts()[1].card == nil)
    }

    @Test func anUnknownStatusStillDecodesAndDraws() throws {
        let card = try #require(try posts()[2].card)
        #expect(card.status == .other("Parked") && card.status.words == "Parked")
        #expect(!card.status.waitsOnYou)
        let none = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":9,"id":"x","text":"t","card":{"headline":"H","points":["a"]}}"#.utf8))
        #expect(none.card?.status == .other(""))
    }

    @Test func aBrokenCardFallsBackToTheTextAndOverlongPointsAreCut() throws {
        let broken = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":9,"id":"x","text":"t","card":{"headline":"  ","status":"Done"}}"#.utf8))
        #expect(broken.card == nil)
        let many = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":9,"id":"x","text":"t","card":{"headline":"H","status":"Done","points":["1","2","3","4","5"]}}"#.utf8))
        #expect(many.card?.points == ["1", "2", "3", "4"])
    }

    @Test func blockedAndNeedsYouWaitOnAPersonAndAreNeverARedState() {
        #expect(RoomCardStatus(words: "Blocked").waitsOnYou && RoomCardStatus(words: "Needs you").waitsOnYou)
        #expect(!RoomCardStatus(words: "Done").waitsOnYou && !RoomCardStatus(words: "In progress").waitsOnYou)
    }

    @Test func detailsOpenTheCardsWriteUpElseTheWholeMessage() throws {
        let p = try posts()
        #expect(p[0].card?.detailsText(fullBody: p[0].fullBody) == "The longer write-up.")
        #expect(p[2].card?.detailsText(fullBody: p[2].fullBody) == "Whole message.")
        #expect(RoomCard(headline: "H", status: .done).detailsText(fullBody: nil) == nil)
    }

    @Test func aCardPostChoosesTheCardRowAndAnOldPostStaysText() throws {
        let rows = parts(try posts())
        #expect(rows.count == 3)
        guard case .card(let card, let full) = rows[0][0] else { Issue.record("no card row"); return }
        #expect(card.headline == "Greenroom 1.11.0 is out" && full == "The whole original message.")
        #expect(rows[1] == [.text("Plain old prose post from before cards.", .normal)])
        guard case .card = rows[2][0] else { Issue.record("unknown status should still be a card"); return }
    }

    @Test func theCardHasAPlainRenderingForCopyAndVoiceOver() throws {
        let plain = try #require(try posts()[0].card).plain
        #expect(plain.hasPrefix("Greenroom 1.11.0 is out \u{00B7} Ready to try\n\u{2022} Full-screen editor"))
        #expect(plain.hasSuffix("For you: Update from the app, or download from the website."))
    }
}
