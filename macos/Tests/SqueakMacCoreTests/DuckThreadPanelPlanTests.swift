import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct DuckThreadPanelPlanTests {
    typealias P = DuckThreadPanelPlan

    private func date(_ ms: Int64) -> Date { Date(timeIntervalSince1970: Double(ms) / 1000) }
    private func person(_ id: String, _ text: String, at: Int64 = 1_000) -> DuckThreadItem {
        DuckThreadItem(id: id, kind: .person, at: date(at), author: .init(kind: .person, name: "You"), text: text)
    }
    private func duck(_ id: String, _ text: String, at: Int64 = 2_000, quote: DuckThreadQuote? = nil) -> DuckThreadItem {
        DuckThreadItem(id: id, kind: .duck, at: date(at), author: .init(kind: .duck, name: "Pixel"), text: text, quote: quote)
    }
    private func tools(_ id: String, _ count: Int, text: String? = nil) -> DuckThreadItem {
        DuckThreadItem(id: id, kind: .tools, at: date(0), author: .init(kind: .duck, name: "Pixel"), text: text, count: count)
    }
    private func ask(open: Bool = true, kind: DuckThreadAsk.Kind = .question, answer: String? = nil) -> DuckThreadItem {
        DuckThreadItem(id: "a1", kind: .ask, at: date(3_000), author: .init(kind: .duck, name: "Pixel"), ask: .init(
            requestId: "req-1", kind: kind, question: "Which branch?",
            options: [.init(letter: "A", text: "main", recommended: true, decision: kind == .question ? nil : "allow"),
                      .init(letter: "B", text: "dev", decision: kind == .question ? nil : "deny")],
            recommended: "A", open: open, answer: answer))
    }

    // MARK: Rows

    @Test func personDuckAndRoomItemsAreFlatMessageRows() {
        let room = DuckThreadItem(id: "r1", kind: .room, at: date(5_000), author: .init(kind: .squeak, name: "Room"), text: "Shipped")
        let rows = P.rows([person("p1", "hi"), duck("d1", "hello"), room])
        #expect(rows.map(\.id) == ["p1", "d1", "r1"])
        guard case .message(_, let who0, _, _, let text0, _, let first0) = rows[0],
              case .message(_, let who1, let name1, _, _, _, let first1) = rows[1],
              case .message(_, let who2, _, _, _, _, _) = rows[2] else { Issue.record("not messages"); return }
        #expect(who0 == .person && text0 == "hi" && first0)
        #expect(who1 == .duck && name1 == "Pixel" && first1)
        #expect(who2 == .room)
    }

    @Test func aRunByOneSenderShowsTheNameOnce() {
        let rows = P.rows([duck("d1", "a", at: 1_000), duck("d2", "b", at: 2_000), duck("d3", "c", at: 1_000 + RoomMessages.groupGap + 5_000)])
        let firsts = rows.map { row -> Bool in if case .message(_, _, _, _, _, _, let f) = row { f } else { false } }
        #expect(firsts == [true, false, true])
    }

    @Test func aQuoteStaysOnItsRow() {
        let rows = P.rows([duck("d1", "ok", quote: .init(postId: "post-9", text: "ship it"))])
        guard case .message(_, _, _, _, _, let quote, _) = rows[0] else { Issue.record("not a message"); return }
        #expect(quote == P.Quote(postId: "post-9", text: "ship it"))
    }

    @Test func toolsAreOneQuietLineInTheDaemonsWords() {
        #expect(P.toolsLine(count: 4) == "ran 4 tools")
        #expect(P.toolsLine(count: 1) == "ran 1 tool")
        let rows = P.rows([tools("t1", 4, text: "ran 4 tools"), duck("d1", "done"), tools("t2", 2)])
        #expect(rows[0] == .tools(id: "t1", line: "ran 4 tools"))
        // Without the daemon's words the count words it.
        #expect(rows[2] == .tools(id: "t2", line: "ran 2 tools"))
    }

    @Test func anOpenAskOffersItsOptionsAndAnAnsweredOneDoesNot() {
        guard case .ask(_, let open) = P.rows([ask()])[0], case .ask(_, let done) = P.rows([ask(open: false)])[0] else {
            Issue.record("not asks"); return
        }
        #expect(open.isOpen && open.options.map(\.text) == ["main", "dev"] && open.options[0].recommended)
        #expect(!done.isOpen)
        #expect(P.answer(done, choosing: "A") == nil)
    }

    @Test func anAnsweredAskKeepsTheAnswer() {
        guard case .ask(_, let done) = P.rows([ask(open: false, answer: "main")])[0] else { Issue.record("not an ask"); return }
        #expect(!done.isOpen && done.answer == "main")
    }

    @Test func rowIdsAreStableAcrossReads() {
        let first = P.rows([person("p1", "hi"), duck("d1", "hello")])
        let second = P.rows([person("p1", "hi"), duck("d1", "hello"), duck("d2", "more")])
        #expect(Array(second.map(\.id).prefix(2)) == first.map(\.id))
    }

    // MARK: Header and answers

    @Test func statusWordsFollowTheDaemonsRollup() {
        #expect(P.statusWords(StatusRollup(state: .working)) == "Working")
        #expect(P.statusWords(StatusRollup(state: .waiting, needsYou: 1)) == "Needs you")
        #expect(P.statusWords(StatusRollup(state: .failed)) == "Failed")
        #expect(P.statusWords(StatusRollup(state: .idle)) == "Idle")
        #expect(P.statusWords(nil) == "Idle")
    }

    @Test func aQuestionAnswerCarriesTheOptionsWordsAndAnApprovalSendsItsDecision() {
        guard case .ask(_, let q) = P.rows([ask()])[0], case .ask(_, let a) = P.rows([ask(kind: .approval)])[0],
              case .ask(_, let plan) = P.rows([ask(kind: .plan)])[0] else { return }
        #expect(P.answer(q, choosing: "B") == .respond(requestId: "req-1", allow: true, answers: ["Which branch?": "dev"]))
        #expect(P.answer(q, choosing: "Z") == nil)
        #expect(P.answer(a, choosing: "A") == .respond(requestId: "req-1", allow: true, answers: nil))
        #expect(P.answer(a, choosing: "B") == .respond(requestId: "req-1", allow: false, answers: nil))
        #expect(P.answer(plan, choosing: "B") == .respond(requestId: "req-1", allow: false, answers: nil))
        var edits = a
        edits.options[0].decision = "allowEditsForChat"
        #expect(P.answer(edits, choosing: "A") == .allowEditsForChat(requestId: "req-1"))
    }

    // MARK: Composer and quote

    @Test func composerStateAndPlaceholder() {
        let idle = P.composer(duckName: "Pixel", draft: "  ", sending: false, quotePostId: nil, items: [])
        #expect(idle.placeholder == "Message Pixel" && !idle.canSend && idle.quote == nil)
        #expect(P.composer(duckName: "Pixel", draft: "hi", sending: false, quotePostId: nil, items: []).canSend)
        #expect(!P.composer(duckName: "Pixel", draft: "hi", sending: true, quotePostId: nil, items: []).canSend)
        #expect(P.placeholder(duckName: "") == "Message the Duck")
    }

    @Test func replyShowsTheQuotedMessageAndRemoveQuoteClearsIt() {
        var state = DuckThreadState()
        state.open(RoomThreadTarget(pondKey: "p", sessionId: "s1", quotePostId: "post-1"))
        #expect(state.target?.quotePostId == "post-1")
        let items = [duck("post-1", "Tests are green")]
        let c = P.composer(duckName: "Pixel", draft: "", sending: false, quotePostId: state.target?.quotePostId, items: items)
        #expect(c.quote == P.Quote(postId: "post-1", text: "Tests are green"))
        // The Reply's own words stand in until the thread lists the message.
        #expect(P.quote(postId: "post-1", items: [], fallback: "Tests are green")?.text == "Tests are green")
        #expect(P.quote(postId: "post-1", items: [], fallback: nil) == nil)
        state.removeQuote()
        #expect(state.target?.quotePostId == nil && state.isOpen)
    }

    // MARK: Panel state, click routing, Esc

    @Test func aPlainRoomClickOpensTheThreadAndCommandClickPins() {
        #expect(P.route(command: false) == .thread)
        #expect(P.route(command: true) == .pinTab)
        var state = DuckThreadState()
        #expect(!state.isOpen)
        state.open(RoomThreadTarget(pondKey: "p", sessionId: "s1"))
        #expect(state.target == RoomThreadTarget(pondKey: "p", sessionId: "s1"))
        state.open(RoomThreadTarget(pondKey: "p", sessionId: "s2"))
        #expect(state.target?.sessionId == "s2")
        state.close()
        #expect(!state.isOpen)
    }

    @Test func theSameDuckClickedAgainKeepsItsQuoteAnotherDuckStartsClean() {
        var state = DuckThreadState()
        state.open(RoomThreadTarget(pondKey: "p", sessionId: "s1", quotePostId: "post-1"))
        state.open(RoomThreadTarget(pondKey: "p", sessionId: "s1"))
        #expect(state.target?.quotePostId == "post-1")
        state.open(RoomThreadTarget(pondKey: "p", sessionId: "s2"))
        #expect(state.target?.quotePostId == nil)
    }

    @Test func escClosesTheThreadPanelBeforeAnythingElseInTheRoom() {
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false, thread: true) == .closeThread)
        // Even in full screen: closing the panel never leaves it.
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false, fullScreen: true, thread: true) == .closeThread)
        // The Stage sits above the panel.
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false, stage: .open, thread: true) == .closeStage)
        // Without a panel Esc still leaves the Room, as before.
        #expect(EscapeRule.step(overlayOpen: false, page: .room, turnRunning: false) == .toDashboard)
        // A sheet or popover still owns the key first.
        #expect(EscapeRule.step(overlayOpen: true, page: .room, turnRunning: false, thread: true) == .nothing)
    }

    @Test func thePanelBesideTheFeedKeepsItAtFourHundredTwentyAndOverlaysWhenNarrow() {
        #expect(P.placement(roomWidth: 1_000) == .beside(width: 380))
        #expect(P.placement(roomWidth: 760) == .beside(width: 340))
        #expect(P.placement(roomWidth: 700) == .over(width: 380))
        #expect(P.placement(roomWidth: 300) == .over(width: 300))
    }

    // MARK: Wire shape and the row hover

    @Test func theDaemonsThreadDrawsAsRows() throws {
        let json = """
        {"sessionId":"s1","duckName":"Pixel","chatStatus":{"activity":"working","working":1,"needsYou":0},
         "items":[
          {"id":"i1","kind":"person","at":"2026-12-06T10:00:00.000Z","author":{"kind":"person","name":"You"},"text":"hi","quote":{"postId":"p9","text":"old"}},
          {"id":"i2","kind":"tools","at":"2026-12-06T10:00:05.000Z","author":{"kind":"duck","name":"Pixel"},"text":"ran 4 tools","count":4},
          {"id":"i3","kind":"mystery","at":"2026-12-06T10:00:06.000Z"},
          {"id":"i4","kind":"ask","at":"2026-12-06T10:00:07.000Z","author":{"kind":"duck","name":"Pixel"},"ask":{"requestId":"r1","kind":"question","question":"Which?","options":[{"letter":"A","text":"A","recommended":true},{"letter":"B","text":"B"}],"open":true}}],
         "latestSeq":42}
        """
        let t = try JSONDecoder().decode(DuckThread.self, from: Data(json.utf8))
        let rows = P.rows(t.items)
        #expect(rows.map(\.id) == ["i1", "i2", "i4"])
        #expect(rows[1] == .tools(id: "i2", line: "ran 4 tools"))
        #expect(P.statusWords(t.chatStatus) == "Working")
    }

    @Test func theHoverShapeIsRoundedAndInsetNeverNegative() {
        #expect(RoomRowPlan.hoverRadius == 8)
        #expect(RoomRowPlan.hoverInset(sideInset: 24) == 16)
        #expect(RoomRowPlan.hoverInset(sideInset: 4) == 0)
    }
}
