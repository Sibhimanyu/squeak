import XCTest
@testable import SqueakMacCore

final class WorkbenchFocusTests: XCTestCase {
    private func key(_ id: String) -> SessionKey { SessionKey(provider: "squeak", hostSessionId: id) }
    /// The chat "a" sits in pond "greenroom", stream "hong-kong"; no other chat is listed.
    private func place(_ k: SessionKey) -> ChatPlace? { k == key("a") ? ChatPlace(pond: "greenroom", workspace: "hong-kong") : nil }
    private func focus(_ l: WorkbenchLocation) -> WorkbenchFocus { WorkbenchFocus.resolve(l, place: place) }

    func testChatInsideAPondFocusesPondAndWorkspace() {
        let f = focus(.chat(key("a")))
        XCTAssertEqual(f, WorkbenchFocus(page: .chat, pond: "greenroom", workspace: "hong-kong", chat: key("a")))
        // The owner's report: a pond is lit with its home open, and just the same with a chat inside it.
        XCTAssertEqual(f.pond, focus(.pondHome(pond: "greenroom")).pond)
    }

    func testChatNotListedHasNoPlace() {
        let f = focus(.chat(key("zzz")))
        XCTAssertEqual(f.page, .chat)
        XCTAssertEqual(f.chat, key("zzz"))
        XCTAssertNil(f.pond)
        XCTAssertNil(f.workspace)
    }

    func testEveryLocationResolvesToExactlyOnePage() {
        let all: [WorkbenchLocation] = [.home, .pondHome(pond: "p"), .pondThread(pond: "p", pondId: "x", threadId: "t"), .pondSettings(pond: "p"), .archived,
                                        .chat(key("a")), .compose(.quickMessage, pond: nil, workspace: nil), .settings(.general), .usage]
        let pages = all.map { focus($0).page }
        XCTAssertEqual(pages.count, 9)
        XCTAssertEqual(Set(pages.map { "\($0)" }).count, 7, "pond pages share one page, the rest differ")
    }
}
