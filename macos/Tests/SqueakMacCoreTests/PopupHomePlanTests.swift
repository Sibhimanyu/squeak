import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Popup Chats tab plan")
struct PopupHomePlanTests {
    @Test func loopingBeatsWaiting() {
        #expect(PopupHomePlan.rowKind(isLooping: true, isWaiting: true, glanceReason: "approval") == .loop)
    }

    @Test func aWaitingChatIsAnAskUnlessTheDaemonSaysApproval() {
        #expect(PopupHomePlan.rowKind(isLooping: false, isWaiting: true, glanceReason: "question") == .ask)
        #expect(PopupHomePlan.rowKind(isLooping: false, isWaiting: true, glanceReason: nil) == .ask)
        #expect(PopupHomePlan.rowKind(isLooping: false, isWaiting: true, glanceReason: "approval") == .approval)
    }

    @Test func aChatNotWaitingIsPlainEvenWithAStaleReason() {
        #expect(PopupHomePlan.rowKind(isLooping: false, isWaiting: false, glanceReason: "approval") == .chat)
    }

    @Test func theReasonComesFromTheRowWithThatKey() throws {
        let json = #"{"needsYou":[{"key":"a","reason":"approval"},{"key":"b","reason":"question"}],"working":[],"rooms":[],"mood":"idle"}"#
        let state = try JSONDecoder().decode(DeskGlanceState.self, from: Data(json.utf8))
        #expect(PopupHomePlan.glanceReason(for: "b", in: state.needsYou) == "question")
        #expect(PopupHomePlan.glanceReason(for: "zzz", in: state.needsYou) == nil)
    }

    @Test func roomsKeepOnlyUnreadOrMentioned() {
        let rooms = [DeskGlanceState.Room(pondId: "p1", unread: 0, mentions: 0), DeskGlanceState.Room(pondId: "p2", unread: 3, mentions: 0),
                     DeskGlanceState.Room(pondId: "p3", unread: 0, mentions: 1)]
        #expect(PopupHomePlan.rooms(rooms).map(\.pondId) == ["p2", "p3"])
    }
}
