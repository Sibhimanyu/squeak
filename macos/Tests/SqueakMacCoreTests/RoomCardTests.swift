import Foundation
import Testing

@testable import SqueakMacCore

// Spec 17.5. The fixture (Fixtures/room-cards/posts.json) is the shape an older daemon served in `RoomPost.card`: one full card,
// one prose post (no `card`), one card with a status this Mac does not know. The Mac decodes them (the dashboard feed reads
// `RoomCard`) but the Room no longer draws a post as a card: see `RoomMessagesTests.aPostWithACardDrawsAsAPlainDuckMessage`.
@Suite("Room cards")
struct RoomCardTests {
    private func posts() throws -> [RoomPost] {
        let url = try #require(Bundle.module.url(forResource: "posts", withExtension: "json", subdirectory: "room-cards"))
        return try JSONDecoder().decode([RoomPost].self, from: Data(contentsOf: url))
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

    @Test func theCardHasAPlainRenderingForCopyAndVoiceOver() throws {
        let plain = try #require(try posts()[0].card).plain
        #expect(plain.hasPrefix("Greenroom 1.11.0 is out \u{00B7} Ready to try\n\u{2022} Full-screen editor"))
        #expect(plain.hasSuffix("For you: Update from the app, or download from the website."))
    }
}
