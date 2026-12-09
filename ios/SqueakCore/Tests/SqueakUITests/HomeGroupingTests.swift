import Foundation
import SqueakCore
import XCTest
@testable import SqueakUI

/// Home: chats grouped by project or by state.
final class HomeGroupingTests: XCTestCase {
    private func chat(_ key: String, _ state: String, repo: String = "storefront", at: String = "2026-10-19T10:00:00Z",
                      choices: PhoneSnapshot.Choices? = nil, question: PhoneSnapshot.Question? = nil,
                      message: String? = nil) -> PhoneSnapshot.Session {
        // The Mac's pond for the repo (its id), so grouping by pond is what these tests see.
        var s = PhoneSnapshot.Session(key: key, conductorSessionId: key, label: "\(repo) · \(key)", agent: "claude", state: state,
                                      lastActivityAt: at, detail: nil, git: nil, contextPercent: nil, turnId: "t", message: message,
                                      choices: choices, title: key, question: question)
        s.pond = .init(id: repo, name: repo)
        return s
    }

    func testProjectsCarryTheirPondAndSharedMarkOnlyWhenTheMacSaidSo() {
        var shop = chat("a", "idle", repo: "shop")
        shop.pond = .init(id: "p1", name: "Shop")
        let docs = chat("b", "idle", repo: "docs", at: "2026-10-19T09:00:00Z")
        let ponds = [PhoneSnapshot.Pond(id: "p1", name: "Shop", shared: true, members: [.init(name: "Asha", online: true)])]
        let groups = Presentation.projects([shop, docs], ponds: ponds)
        XCTAssertEqual(groups.map(\.name), ["Shop", "docs"])
        XCTAssertTrue(groups[0].shared)
        XCTAssertFalse(groups[1].shared)
        XCTAssertFalse(Presentation.projects([shop, docs]).contains { $0.shared })
    }

    func testALoopingChatIsUnderNeedsYouUntilTheFlagClears() {
        var loop = chat("l", "working")
        loop.looping = .init(label: "Run npm test", count: 4)
        XCTAssertTrue(loop.needsYou)
        XCTAssertTrue(Presentation.inFilter(loop, .needsYou))
        XCTAssertFalse(Presentation.inFilter(loop, .working))
        XCTAssertEqual(Presentation.ask(loop), "Repeating a failing step: Run npm test ×4")
        XCTAssertEqual(Presentation.statusGroups([loop, chat("w", "working")]).map(\.filter), [.needsYou, .working])
        loop.looping = nil
        XCTAssertFalse(loop.needsYou)
        XCTAssertTrue(Presentation.inFilter(loop, .working))
        // Not while finished: the flag only counts while the chat works.
        var done = chat("d", "finished")
        done.looping = .init(label: "x", count: 3)
        XCTAssertFalse(done.needsYou)
    }

    func testStatusListsOnlyStatesWithChatsInAttentionOrder() {
        let chats = [chat("a", "awaiting_input"), chat("b", "awaiting_approval"), chat("c", "working"), chat("d", "finished"), chat("e", "idle")]
        XCTAssertEqual(Presentation.statusGroups(chats).map(\.filter), [.needsYou, .working, .done, .idle])
        XCTAssertEqual(Presentation.statusGroups(chats).map(\.count), [2, 1, 1, 1])
        XCTAssertEqual(Presentation.statusGroups(chats + [chat("f", "error")]).map(\.filter), [.needsYou, .working, .done, .error, .idle])
        XCTAssertEqual(Presentation.statusGroups([chat("c", "working")]).map(\.filter), [.working])
        XCTAssertTrue(Presentation.inFilter(chat("e", "idle"), .idle))
        XCTAssertFalse(Presentation.inFilter(chat("f", "error"), .idle))
    }







    func testProjectsGroupByRepoNewestFirstEvenWhenAnOlderChatNeedsYou() {
        let chats = [
            chat("t1", "working", repo: "squeak", at: "2026-10-19T10:30:00Z"),
            chat("p1", "finished", repo: "storefront", at: "2026-10-19T09:30:00Z"),
            chat("p2", "awaiting_input", repo: "storefront", at: "2026-10-19T09:00:00Z"),
            chat("i1", "idle", repo: "compass", at: "2026-10-19T09:45:00Z"),
            chat("s1", "finished", repo: "atlas", at: "2026-10-19T10:00:00Z"),
        ]
        let projects = Presentation.projects(chats)
        XCTAssertEqual(projects.map(\.name), ["squeak", "atlas", "compass", "storefront"])
        // The older chat that needs you does not outrank the newer one that finished.
        XCTAssertEqual(projects.last?.sessions.map(\.key), ["p1", "p2"])
    }

    func testStatusGroupRowsAreNewestFirst() {
        let rows = [chat("old", "working", at: "2026-10-19T08:00:00Z"), chat("new", "working", at: "2026-10-19T11:00:00Z"),
                    chat("mid", "working", at: "2026-10-19T09:00:00Z")]
        XCTAssertEqual(Presentation.newestFirst(rows).map(\.key), ["new", "mid", "old"])
        // Ties are stable by title.
        XCTAssertEqual(Presentation.newestFirst([chat("b", "idle"), chat("a", "idle")]).map(\.key), ["a", "b"])
    }

    func testAChatWithoutAPondIsInOtherWhateverItsLabelSays() {
        var loose = chat("x", "working")
        loose = .init(key: "x", conductorSessionId: nil, label: "scratch", agent: "codex", state: "working", lastActivityAt: "",
                      detail: nil, git: nil, contextPercent: nil, turnId: nil, message: nil, choices: nil)
        XCTAssertEqual(Presentation.projectName(loose), "Other")
        XCTAssertEqual(Presentation.projects([loose]).map(\.id), ["other"])
    }

    func testOneTapAnswersOnlyWhereThePhoneCanAnswer() {
        let prompt = PhoneSnapshot.Question.Prompt(question: "Retry how?", header: nil, multiSelect: false,
                                                   options: [.init(label: "Automatically", description: nil), .init(label: "Ask the customer", description: nil)])
        let asked = chat("q", "awaiting_input", question: .init(toolUseId: "toolu_1", questions: [prompt]))
        XCTAssertEqual(Presentation.quickAnswers(asked), [.option(label: "Automatically"), .option(label: "Ask the customer")])
        XCTAssertEqual(Presentation.ask(asked), "Retry how?")
        // A plan, several questions, or multi-select: open the chat instead.
        XCTAssertEqual(Presentation.quickAnswers(chat("p", "awaiting_input", question: .init(toolUseId: "t", questions: [], plan: "Do it"))), [])
        XCTAssertEqual(Presentation.quickAnswers(chat("m", "awaiting_input", question: .init(toolUseId: "t", questions: [prompt, prompt]))), [])
        // Lettered options on a finished chat go out as a reply; held inside Conductor, they cannot.
        let choices = PhoneSnapshot.Choices(question: "Which?", options: [.init(letter: "A", title: "One"), .init(letter: "B", title: "Two")], recommended: "A")
        XCTAssertEqual(Presentation.quickAnswers(chat("f", "finished", choices: choices)).map(\.title), ["A  One", "B  Two"])
        XCTAssertEqual(Presentation.quickAnswers(chat("w", "awaiting_input", choices: choices)), [])
        XCTAssertEqual(Presentation.ask(chat("a", "awaiting_approval")), "Wants approval for a tool call. Answer it on your Mac.")
    }




    func testAChatKeepsItsLastViewWhileTheMacMovesItBetweenLists() {
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        var seen = SeenSessions()
        let quiet = chat("q", "idle")
        let snapshot = PhoneSnapshot(v: 1, mac: "m", generatedAt: "", duck: .init(blockedCount: 0, workingCount: 0),
                                     sessions: [], recent: [quiet])
        seen.record(snapshot, now: t0)
        // Now in neither list: the active one does not have it yet and the recent one let it go.
        let gap = PhoneSnapshot(v: 1, mac: "m", generatedAt: "", duck: .init(blockedCount: 0, workingCount: 0), sessions: [], recent: [])
        XCTAssertNil(gap.session("q"))
        XCTAssertEqual(seen.session("q", now: t0.addingTimeInterval(5))?.key, "q")
        // A chat that really went away is gone after the grace.
        XCTAssertNil(seen.session("q", now: t0.addingTimeInterval(SeenSessions.grace + 1)))
        XCTAssertNil(seen.session("never"))
    }

    private func earlier(_ key: String, repo: String, agent: String = "claude", state: String = "idle", open: Bool? = true,
                         at: String = "2026-10-19T10:00:00Z") -> PhoneSnapshot.Session {
        var s = PhoneSnapshot.Session(key: key, conductorSessionId: key, label: "\(repo) · \(key)", agent: agent, state: state,
                                      lastActivityAt: at, detail: nil, git: nil, contextPercent: nil, turnId: "t", message: nil,
                                      choices: nil, title: key)
        s.pond = .init(id: repo, name: repo)
        s.open = open
        return s
    }



    func testAChatClosedInConductorCannotBeRepliedTo() {
        XCTAssertNil(Presentation.replyBlock(earlier("o", repo: "r", open: true)))
        XCTAssertNil(Presentation.replyBlock(earlier("u", repo: "r", open: nil)))
        XCTAssertEqual(Presentation.replyBlock(earlier("c", repo: "r", open: false)), "Closed in Conductor. Reopen its tab there to reply.")
    }
}


final class ProjectInboxTests: XCTestCase {
    private func chat(_ key: String, _ state: String, repo: String, hour: Int) -> PhoneSnapshot.Session {
        var s = PhoneSnapshot.Session(key: key, conductorSessionId: nil, label: "\(repo) · main", agent: "claude", state: state,
                                      lastActivityAt: String(format: "2026-11-09T%02d:00:00Z", hour), detail: "Latest reply",
                                      git: nil, contextPercent: nil, turnId: nil, message: "Done", choices: nil)
        s.pond = .init(id: repo, name: repo)
        return s
    }


    func testNewReplyBumpsImmediatelyAndOpeningChatClearsPriority() throws {
        let busy = chat("run", "working", repo: "running", hour: 12)
        let first = chat("done", "finished", repo: "reply", hour: 11)
        let projects = Presentation.projects([busy, first])
        XCTAssertEqual(ProjectInbox.ordered(projects, seen: [:]).first?.name, "running")
        let reply = chat("done", "finished", repo: "reply", hour: 13)
        let updated = Presentation.projects([busy, reply])
        XCTAssertEqual(ProjectInbox.ordered(updated, seen: [:]).first?.name, "reply")
        XCTAssertTrue(ProjectInbox.isUnread(reply, seen: [:]))
        let opened = try XCTUnwrap(Age.date(reply.lastActivityAt)).timeIntervalSince1970 + 5
        let seen = [reply.key: opened]
        XCTAssertFalse(ProjectInbox.isUnread(reply, seen: seen))
        XCTAssertEqual(ProjectInbox.ordered(updated, seen: seen).first?.name, "running")
        let later = chat("done", "finished", repo: "reply", hour: 14)
        XCTAssertTrue(ProjectInbox.isUnread(later, seen: seen))
        XCTAssertEqual(ProjectInbox.ordered(Presentation.projects([busy, later]), seen: seen).first?.name, "reply")
    }


}
