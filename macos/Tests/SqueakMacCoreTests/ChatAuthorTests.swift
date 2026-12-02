import Foundation
import Testing

@testable import SqueakMacCore

// Spec 21.9a. Fixtures (Fixtures/chat-authors) are the shape the daemon serves since 21.8: `author {kind,id,name}` on chat
// items, `resolution.approver` on a request. The Mac reads the field; it never builds "Asha: " text.
@Suite("Chat item authors")
struct ChatAuthorTests {
    private func load(_ name: String) throws -> Data {
        let url = try #require(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "chat-authors"))
        return try Data(contentsOf: url)
    }
    private struct Rows: Decodable { var messages: [NativeMessage] }
    private struct Reqs: Decodable { var requests: [NativeRequest] }

    @Test func authorDecodesWithKindAndAbsentIsNil() throws {
        let rows = try JSONDecoder().decode(Rows.self, from: load("messages")).messages
        #expect(rows[0].author == NativeAuthor(id: "m1", name: "Asha", kind: .person))
        #expect(rows[1].author?.kind == .duck)
        #expect(rows[2].author?.kind == .room)
        #expect(rows[3].author?.kind == nil)
        #expect(rows[4].author == nil)
    }

    @Test func messageRowsShowTheAuthorFromTheFieldNotTheText() throws {
        let rows = try JSONDecoder().decode(Rows.self, from: load("messages")).messages
        let messages = NativeTranscript.map(rows).messages
        let chips = messages.map(AuthorChip.of)
        #expect(chips[0] == AuthorChip(name: "Asha", kind: .person))
        #expect(chips[1] == AuthorChip(name: "Pixel", kind: .duck))
        #expect(chips[2] == AuthorChip(name: "Squeak", kind: .room))
        #expect(chips[3] == AuthorChip(name: "Ravi", kind: .person))  // from before 21.8: a pond member
        #expect(chips[4] == nil)  // no author reads as today
        #expect(messages.map(\.text) == ["Please fix the build", "Review done", "Task opened", "From before 21.8", "My own words"])
        #expect(chips[0]?.tag == nil && chips[1]?.tag == "Duck" && chips[2]?.tag == "Squeak")
        #expect(chips[1]?.accessibilityLabel == "From Pixel, Duck")
    }

    @Test func aTimelineAuthorsKindReachesTheMessage() {
        let who = TimelineAuthor(id: "d1", name: "Pixel", kind: .duck)
        var t = TurnTimeline()
        t.send(nonce: "n1", text: "hi", author: who)
        let m = t.messages(me: nil).first
        #expect(m.flatMap(AuthorChip.of) == AuthorChip(name: "Pixel", kind: .duck))
    }

    @Test func anApprovalSaysWhoApproved() throws {
        let reqs = try JSONDecoder().decode(Reqs.self, from: load("requests")).requests
        #expect(ApprovalPresentation.approvedBy(reqs[0]) == "Approved by Asha")
        #expect(ApprovalPresentation.approvedBy(reqs[1]) == nil)  // answered before 21.8
        #expect(ApprovalPresentation.approvedBy(reqs[2]) == nil)  // still waiting
    }
}
