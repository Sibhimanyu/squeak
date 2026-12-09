import Foundation
import Testing

@testable import SqueakMacCore

@Suite("ItemComposer")
struct ItemComposerTests {
    private func duck(
        _ id: String, _ name: String, pond: String = "p1", open: Bool = true, session: String? = "s", takes: Bool = true,
        activity: PondDuckActivity = .idle, active: Int64 = 0
    ) -> ItemComposerDuck {
        ItemComposerDuck(
            id: id, name: name, pondId: pond, pondName: pond == "p1" ? "StuTalk" : "Other", sessionId: session, isOpen: open,
            activity: activity, chatTakesMessages: takes, lastActiveAt: active)
    }

    private func resolve(
        _ ducks: [ItemComposerDuck], picked: String? = nil, owner: String? = nil, openedFrom: String? = nil, last: String? = nil
    ) -> ItemComposerTarget {
        ItemComposerTargeting.resolve(
            pondId: "p1", pondName: "StuTalk", ducks: ducks, picked: picked, owner: owner, openedFrom: openedFrom, lastTalkedTo: last)
    }

    // MARK: Target resolution

    @Test func theItemsOwnDuckWinsOverOpenedFromAndLast() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy"), duck("c", "Kiwi")]
        #expect(resolve(ducks, owner: "a", openedFrom: "b", last: "c").duck?.id == "a")
    }

    @Test func aPickBeatsEverythingWhileThatDuckExists() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy")]
        #expect(resolve(ducks, picked: "b", owner: "a").duck?.id == "b")
        #expect(resolve(ducks, picked: "gone", owner: "a").duck?.id == "a")
    }

    @Test func withNoOwnerTheOpenedFromDuckThenTheLastTalkedTo() {
        let ducks = [duck("a", "Upma"), duck("b", "Poppy")]
        #expect(resolve(ducks, openedFrom: "a", last: "b").duck?.id == "a")
        #expect(resolve(ducks, openedFrom: nil, last: "b").duck?.id == "b")
    }

    @Test func aDuckThatCannotReceiveIsSkippedUnlessItIsOwnerOrPick() {
        let ducks = [duck("a", "Upma", open: false), duck("b", "Poppy", active: 5)]
        #expect(resolve(ducks, owner: "a").duck?.id == "a")  // named: stays, Send says why not
        #expect(resolve(ducks, picked: "a").duck?.id == "a")
        #expect(resolve(ducks, openedFrom: "a", last: "b").duck?.id == "b")
        #expect(resolve(ducks, last: "a").duck?.id == "b")
    }

    @Test func otherPondsDucksNeverResolve() {
        let ducks = [duck("a", "Upma", pond: "p2")]
        #expect(resolve(ducks, picked: "a", owner: "a", last: "a") == .newDuck(pondId: "p1", pondName: "StuTalk"))
    }

    // MARK: Target line

    // MARK: Send enabled comes from the daemon's word about the Duck

    private func state(_ d: ItemComposerDuck, text: String = "hello") -> ItemComposerState {
        var s = ItemComposerState(host: .docked, target: .duck(d))
        s.text = text
        return s
    }

    // MARK: Context chips: offered, removable, never silent

    // MARK: Progress strip

    // MARK: Every item tab

    // MARK: Route: the daemon's verdicts decide, never a role

    private func can(_ map: [String: PondVerdict]) -> PondCan { PondCan(PondVerdicts(map: map)) }
    private let owner = ["message-duck": PondVerdict.allowed, "post-room": .allowed]
    private let memberRoom = ["message-duck": PondVerdict.refused("Members reach Ducks in the Room."), "post-room": .allowed]
    private let viewer = ["message-duck": PondVerdict.refused("You can read but not send."), "post-room": .refused("You can read but not send.")]

    private func routed(_ verdicts: [String: PondVerdict]?, text: String = "hi") -> ItemComposerState {
        var s = ItemComposerState(host: .docked, target: .duck(duck("a", "Upma")), can: verdicts.map(can) ?? PondCan())
        s.text = text
        return s
    }

    @Test func aMemberUnderRoomPolicySendsThroughTheRoom() {
        let s = routed(memberRoom)
        #expect(s.route == .room && s.send()?.route == .room && s.canSend)
    }

    @Test func aViewerCannotSendAndSaysWhy() {
        let s = routed(viewer)
        #expect(!s.canSend && s.send() == nil && s.disabledReason == "You can read but not send.")
    }

}
