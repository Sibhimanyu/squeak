import Foundation
import Testing
@testable import SqueakMacCore

@Suite("A shared pond works like one's own")
struct PondAccessTests {
    private func access(_ role: PondRole, mine: Bool = false, starterName: String = "Aarav", asks: Bool? = nil) -> ThreadAccess {
        ThreadAccess(role: role, starter: "starter", me: mine ? "starter" : "me", starterName: starterName, asks: asks, can: .daemon(role))
    }

    @Test func aMemberMessagesSteersAnswersAndReadsChangesOnSomeoneElsesThread() {
        let a = access(.member)
        for action in [ThreadAccess.Action.message, .steer, .answer, .viewChanges] { #expect(a.gate(action).enabled && a.gate(action).tooltip == nil) }
        #expect(a.composer(working: false) == .open(placeholder: "Message"))
        #expect(a.composer(working: true) == .open(placeholder: "Message, \u{21B5} queue \u{00B7} \u{2318}\u{21B5} steer"))
        #expect(a.canAnswer)
    }

    @Test func theOwnerApprovesEditsAndStopsOnEveryDuckIncludingOneAMemberStarted() {
        for mine in [false, true] {
            let a = access(.owner, mine: mine)
            #expect(a.gate(.approve) == ThreadAccess.Gate(enabled: true, tooltip: nil, visible: true))
            #expect(a.gate(.stop) == ThreadAccess.Gate(enabled: true, tooltip: nil, visible: true))
        }
        #expect(access(.owner).gate(.message).enabled)
    }

    @Test func aMemberNeverApprovesOrStopsEvenOnTheDuckTheyStartedAndAViewerNeverEither() {
        for role in [PondRole.member, .viewer] {
            for mine in [false, true] {
                let a = access(role, mine: mine)
                #expect(a.gate(.approve) == ThreadAccess.Gate(enabled: false, tooltip: "Only the Owner can approve edits", visible: true))
                #expect(a.gate(.stop) == ThreadAccess.Gate(enabled: false, tooltip: "Only the Owner can stop a duck", visible: true))
            }
        }
    }

    @Test func aViewerWatchesOnlyAndTheComposerIsOneMutedLine() {
        let v = access(.viewer)
        #expect(v.composer(working: true) == .watchOnly(line: "You can watch this pond"))
        #expect(ThreadAccess.watchLine == "You can watch this pond")
        for action in [ThreadAccess.Action.message, .steer, .answer] { #expect(!v.gate(action).enabled) }
        #expect(!v.canAnswer)
        #expect(v.gate(.viewChanges).enabled)
    }

    @Test func aChatThatRunsWithoutAskingTakesOnlyItsStarter() {
        #expect(access(.member, asks: false).composer(working: false) == .closed(reason: "Only Aarav can message this duck while it runs without asking."))
        #expect(!access(.member, asks: false).gate(.message).enabled)
        #expect(access(.member, mine: true, asks: false).composer(working: false) == .open(placeholder: "Message"))
        #expect(access(.member, asks: true).gate(.message).enabled && access(.member, asks: nil).gate(.message).enabled)
    }

    @Test func onlyTheStarterTogglesPrivateAndOthersDoNotSeeIt() {
        #expect(access(.member, mine: true).gate(.togglePrivate).visible)
        #expect(!access(.member).gate(.togglePrivate).visible && !access(.member).gate(.togglePrivate).enabled)
        // no identity yet: never mine
        #expect(!ThreadAccess(role: .member, starter: "", me: nil, starterName: "").isMine)
    }

}

@Suite("Avatars and the group chat")
struct GroupChatTests {
    private func user(_ id: Int, _ by: String?) -> ThreadRow { .user(id: id, by: by, text: "m\(id)", at: nil) }
    private func agent(_ id: Int) -> ThreadRow { .agent(id: id, text: "a\(id)", at: nil) }
    private let names = ["me": "Sibhi R", "aa": "Aarav Patel", "starter": "Mira"]

}
