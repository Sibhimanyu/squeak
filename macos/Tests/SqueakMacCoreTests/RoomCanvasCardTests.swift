import Foundation
import Testing
@testable import SqueakMacCore

/// Canvas cards on a duck's done line: what the card says and what a tap opens.
@Suite struct RoomCanvasCardTests {
    private let json = """
    {"seq":1,"id":"p1","author":{"kind":"agent","name":"Pip"},"sessionId":"s1","kind":"done","level":"room","text":"Finished the deck",
     "canvases":[{"id":"abc123","path":"/Users/sam/app/canvases/pitch.canvas","slug":"pitch","title":"Pitch","kind":"deck","artboards":3},{"bad":true}],"at":5}
    """

    @Test func decodesCardsAndDropsBadOnes() throws {
        let post = try JSONDecoder().decode(RoomPost.self, from: Data(json.utf8))
        #expect(post.canvases.count == 1)
        #expect(post.canvases[0].title == "Pitch")
    }

    @Test func aPostWithoutCanvasesHasNone() throws {
        let post = try JSONDecoder().decode(RoomPost.self, from: Data(#"{"seq":1,"id":"p","text":"hi","at":1}"#.utf8))
        #expect(post.canvases.isEmpty)
    }

    @Test func subtitleIsBetaAndPadsNeverAKind() {
        let old = RoomCanvasCard(id: "i", path: "/p", title: "Pitch", artboards: 3)
        #expect(old.subtitle == "Canvas \u{00B7} Beta \u{00B7} 3 Pads")
        #expect(RoomCanvasCard(id: "i", title: "Logo", artboards: 1).subtitle == "Canvas \u{00B7} Beta \u{00B7} 1 Pad")
    }

    @Test func ownerOpensTheFolderAndMemberTheViewOnlyBundle() {
        let c = RoomCanvasCard(id: "abc123", path: "/Users/sam/app/canvases/pitch.canvas", title: "Pitch", artboards: 3)
        #expect(c.openPath(memberView: false) == "/Users/sam/app/canvases/pitch.canvas")
        #expect(c.openPath(memberView: true) == "abc123")
    }
}
