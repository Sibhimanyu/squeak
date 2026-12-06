import Foundation
import Testing

@testable import SqueakMacCore

/// The Stage's prompt bar presses a moment through `WorkCardPress`, the path `WorkCardView.press` uses: same task, same action, so the
/// decider stamp is the card's.
@Suite struct WorkCardPressTests {
    private let duck = WorkDuck(duckId: "d", name: "Bean", sessionId: "s1")
    private let asker = WorkPerson(kind: .person, id: "u", name: "Sibhi")

    private func card(status: WorkCardStatus, moment: WorkMoment, child: String? = nil) -> WorkCard {
        WorkCard(id: "t", postId: "p", title: "Footer", askedBy: asker, duck: duck, status: status, moment: moment, momentTaskId: child)
    }

    @Test func aMomentChipOnTheBarResolvesToTheCardsOwnTargetAndAction() throws {
        let c = card(status: .asking, moment: .approval(requestId: "r", text: "Run", command: "ls", answered: nil), child: "child-1")
        let plan = StageBarPlan(duckName: "Bean", working: false, statusWords: "Waiting", drawer: .closed, card: WorkCardPresentation(c))
        let buttons = try #require(plan.moment).buttons
        #expect(buttons.count == 2)
        for button in buttons {
            guard case .act(let action) = button.kind else { Issue.record("not an action"); continue }
            // What the card does for the same button.
            #expect(WorkCardPress.resolve(button, on: c) == .act(taskId: c.target(for: action), action: action))
        }
        // Allow once and Deny go to the child Task the moment belongs to.
        #expect(WorkCardPress.resolve(buttons[0], on: c) == .act(taskId: "child-1", action: .allowRequest(requestId: "r")))
    }

    @Test func shipGoesToTheCardsOwnTaskNotTheChild() throws {
        let pr = WorkMoment.PR(number: 214, url: "https://github.com/x/y/pull/214", state: .open)
        let c = card(status: .done, moment: .result(pr: pr, diffstat: nil, tests: nil, release: nil, summary: nil, shipped: nil), child: "child-1")
        let buttons = try #require(StageMoment(WorkCardPresentation(c))).buttons
        let ship = try #require(buttons.first { $0.kind == .act(.ship) })
        #expect(WorkCardPress.resolve(ship, on: c) == .act(taskId: "t", action: .ship))
    }

    @Test func openPRIsAWebLinkAndOnlyWebLinks() throws {
        let pr = WorkMoment.PR(number: 1, url: "https://github.com/x/y/pull/1", state: .open)
        let c = card(status: .done, moment: .result(pr: pr, diffstat: nil, tests: nil, release: nil, summary: nil, shipped: nil))
        let open = try #require(StageMoment(WorkCardPresentation(c))).buttons.first { if case .openURL = $0.kind { true } else { false } }
        var link = try #require(open)
        #expect(WorkCardPress.resolve(link, on: c) == .openURL(URL(string: "https://github.com/x/y/pull/1")!))
        link.kind = .openURL("file:///etc/passwd")
        #expect(WorkCardPress.resolve(link, on: c) == .ignored)
    }

    @Test func aButtonThatIsNotPressableDoesNothing() throws {
        let c = card(status: .asking, moment: .approval(requestId: "r", text: "Run", command: nil, answered: nil))
        var allow = try #require(StageMoment(WorkCardPresentation(c))).buttons[0]
        allow.state = .inFlight
        #expect(WorkCardPress.resolve(allow, on: c) == .ignored)
        allow.state = .disabled
        #expect(WorkCardPress.resolve(allow, on: c) == .ignored)
    }

    @Test func askForChangesOpensTheWordsFieldAndOpenChatNamesTheSession() {
        let c = card(status: .done, moment: .approval(requestId: "r", text: "x", command: nil, answered: nil))
        let ask = WorkCardPresentation.Button(id: "a", title: "Ask for changes", role: .secondary, kind: .askChanges, state: .idle)
        let chat = WorkCardPresentation.Button(id: "c", title: "Open", role: .quiet, kind: .openChat(sessionId: "s1"), state: .idle)
        #expect(WorkCardPress.resolve(ask, on: c) == .askChanges)
        #expect(WorkCardPress.resolve(chat, on: c) == .openChat(sessionId: "s1"))
    }
}
