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

    @Test func anApprovalSaysWhoApproved() throws {
        let reqs = try JSONDecoder().decode(Reqs.self, from: load("requests")).requests
        #expect(ApprovalPresentation.approvedBy(reqs[0]) == "Approved by Asha")
        #expect(ApprovalPresentation.approvedBy(reqs[1]) == nil)  // answered before 21.8
        #expect(ApprovalPresentation.approvedBy(reqs[2]) == nil)  // still waiting
    }
}
