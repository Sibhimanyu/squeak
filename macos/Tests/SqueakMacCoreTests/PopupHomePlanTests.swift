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

    @Test func theReasonComesFromTheRowWithThatKey() throws {
        let json = #"{"needsYou":[{"key":"a","reason":"approval"},{"key":"b","reason":"question"}],"working":[],"rooms":[],"mood":"idle"}"#
        let state = try JSONDecoder().decode(DeskGlanceState.self, from: Data(json.utf8))
        #expect(PopupHomePlan.glanceReason(for: "b", in: state.needsYou) == "question")
        #expect(PopupHomePlan.glanceReason(for: "zzz", in: state.needsYou) == nil)
    }

}
