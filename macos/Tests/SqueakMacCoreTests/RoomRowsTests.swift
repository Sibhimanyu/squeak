import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RoomRowsTests {
    private func thread(_ id: String, name: String) -> RoomThread {
        RoomThread(sessionId: id, title: "T", agent: "claude", state: .idle, name: name, isOpen: true)
    }
    private let ducks = [("s1", "Sage 2"), ("s2", "Dot 2")]
    private var threads: [RoomThread] { ducks.map { thread($0.0, name: $0.1) } }

    @Test func mineIsMarkedOnlyByItsLineEveryoneElseHasAnAvatarAndName() {
        #expect(RoomRowPlan.isOwn(.me))
        #expect(!RoomRowPlan.isOwn(.person("Anya")))
        #expect(!RoomRowPlan.isOwn(.duck(nil, sessionId: "s1", fallbackName: "Sage 2", agent: nil)))
        #expect(RoomRowPlan.showsHeader(index: 0))
        #expect(!RoomRowPlan.showsHeader(index: 1))
    }

    @Test func theRoomShowsNoAgentTagOnADuckOnlyYouOnMine() {
        let claudeDuck = RoomMessageAuthor.duck(RoomThread(sessionId: "s1", title: "T", agent: "claude", state: .idle, name: "Upma", isOpen: true), sessionId: "s1", fallbackName: "T", agent: "claude")
        let codexDuck = RoomMessageAuthor.duck(nil, sessionId: "s2", fallbackName: "Nibs", agent: "codex")
        #expect(RoomRowPlan.tag(for: claudeDuck) == nil)
        #expect(RoomRowPlan.tag(for: codexDuck) == nil)
        #expect(RoomRowPlan.tag(for: .person("Anya")) == nil)
        #expect(RoomRowPlan.tag(for: .me) == "you")
    }

    @Test func groupsBreakAfterFiveMinutes() {
        #expect(RoomMessages.groupGap == 5 * 60 * 1000)
    }

    @Test func rowMetricsFollowTheMock() {
        #expect(RoomRowPlan.textInset == 46)
        #expect(RoomRowPlan.avatar == 34 && RoomRowPlan.gutterGap == 12)
        #expect(RoomRowPlan.rowPad == 7 && RoomRowPlan.continuationPad == 3 && RoomRowPlan.groupLead == 9)
        #expect(RoomRowPlan.readingWidth == Tokens.Workbench.contentWidth - 46 && RoomRowPlan.nameSize == 14)
    }

    @Test func ownStatesReadSendingSentFailed() {
        #expect(RoomRowPlan.words(RoomRowPlan.ownState(pending: false, failed: false)) == nil)
        #expect(RoomRowPlan.words(RoomRowPlan.ownState(pending: true, failed: false)) == "Sending\u{2026}")
        #expect(RoomRowPlan.words(RoomRowPlan.ownState(pending: true, failed: true)) == "Not sent")
    }

    // MARK: Long messages

    @Test func aMessageShowsInFullUnlessUnusuallyLong() {
        let three = "One.\nTwo.\nThree."
        #expect(RoomRowPlan.clip(three) == .init(shown: three, clipped: false))
        let longish = (1...12).map { "line \($0)" }.joined(separator: "\n")
        #expect(!RoomRowPlan.isLong(longish))
        #expect(!RoomRowPlan.clip(longish).clipped)
        // A long paragraph is not cut by sentence: it wraps and shows in full while it fits twelve lines.
        let paragraph = String(repeating: "word ", count: 120)
        #expect(!RoomRowPlan.isLong(paragraph))
    }

    @Test func overTwelveLinesEndsWithOpenInChatAndKeepsTheFirstTwelve() {
        let text = (1...20).map { "line \($0)" }.joined(separator: "\n")
        #expect(RoomRowPlan.isLong(text))
        let clip = RoomRowPlan.clip(text)
        #expect(clip.clipped)
        #expect(clip.shown == (1...12).map { "line \($0)" }.joined(separator: "\n"))
        #expect(RoomRowPlan.openLabel(name: "Kit") == "Open in Kit\u{2019}s chat")
        #expect(RoomRowPlan.openLabel(name: " ") == "Open in chat")
    }

    @Test func wrappedLinesCountTowardTheLimit() {
        let wide = String(repeating: "x", count: RoomRowPlan.charsPerLine * 13)
        #expect(RoomRowPlan.estimatedLines(wide) == 13)
        let clip = RoomRowPlan.clip(wide)
        #expect(clip.clipped && clip.shown.hasSuffix("\u{2026}"))
        #expect(clip.shown.count <= RoomRowPlan.charsPerLine * RoomRowPlan.longLines + 1)
    }

    @Test func aCutInsideACodeBlockClosesTheFence() {
        let code = "Run:\n```\n" + (1...20).map { "cmd \($0)" }.joined(separator: "\n") + "\n```\nDone."
        let clip = RoomRowPlan.clip(code)
        #expect(clip.clipped)
        #expect(clip.shown.hasSuffix("```"))
        #expect(clip.shown.components(separatedBy: "```").count - 1 == 2)
    }

    @Test func clipNeverChangesForTheSameText() {
        let text = (1...30).map { "item \($0)" }.joined(separator: "\n")
        #expect(RoomRowPlan.clip(text) == RoomRowPlan.clip(text))
    }

    // MARK: Hover actions

    private func message(by author: RoomMessageAuthor, canMakeTask: Bool = false, postId: String? = nil) -> RoomMessage {
        var m = RoomMessage(id: "m", at: 1, author: author, parts: [.text("hello", .normal)])
        m.canMakeTask = canMakeTask; m.postId = postId
        return m
    }

    @Test func hoverBarIsReplyMakeTaskCopyInThatOrder() {
        let m = message(by: .person("Anya"), canMakeTask: true, postId: "p1")
        #expect(RoomRowPlan.actions(for: m, text: "hello", canReply: true) == [.reply, .makeTask, .copy])
        #expect(RoomRowPlan.Action.makeTask.rawValue == "Make task")
    }

    @Test func myOwnRowHasNoReplyAndAMessageThatCannotBeATaskHasNoMakeTask() {
        let mine = message(by: .me, canMakeTask: true, postId: "p1")
        #expect(RoomRowPlan.actions(for: mine, text: "hello", canReply: true) == [.makeTask, .copy])
        let duck = message(by: .duck(nil, sessionId: "s1", fallbackName: "Kit", agent: nil))
        #expect(RoomRowPlan.actions(for: duck, text: "hello", canReply: true) == [.reply, .copy])
        #expect(RoomRowPlan.actions(for: duck, text: "hello", canReply: false) == [.copy])
    }

    // MARK: Written by Squeak

    @Test func aFallbackSummaryCarriesAQuietMark() {
        var m = message(by: .duck(nil, sessionId: "s1", fallbackName: "Kit", agent: nil))
        #expect(RoomRowPlan.fallbackMark(for: m) == nil)
        m.fallback = true
        #expect(RoomRowPlan.fallbackMark(for: m) == "written by Squeak")
    }

    // MARK: Unread

    private func group(_ id: String, _ author: RoomMessageAuthor, at times: [Int64]) -> RoomItem {
        .group(RoomMessageGroup(author: author, messages: times.enumerated().map { RoomMessage(id: "\(id)\($0.offset)", at: $0.element, author: author, parts: [.text("x", .normal)]) }))
    }
    private let kit = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Kit", agent: nil)

    @Test func whatArrivesWhileLookingAtTheRoomNeverEarnsADivider() {
        let items: [RoomItem] = [group("a", kit, at: [10]), group("c", kit, at: [30]), group("d", kit, at: [40, 50])]
        // The visit began when 30 was the newest: 40 and 50 arrived under the person's eyes.
        let out = RoomUnread.insert(into: items, seenAt: 15, through: 30)
        #expect(out.map(\.id) == ["g:a0", "unread", "g:c0", "g:d0"])
        #expect(out[1] == .unread(count: 1))
        #expect(RoomUnread.insert(into: items, seenAt: 35, through: 30) == items)
    }

    @Test func theDividerSitsBeforeTheFirstUnseenThingFromSomeoneElse() {
        let items: [RoomItem] = [group("a", kit, at: [10]), group("b", .me, at: [20]), group("c", kit, at: [30, 31]), group("d", kit, at: [40])]
        let out = RoomUnread.insert(into: items, seenAt: 15)
        #expect(out.map(\.id) == ["g:a0", "g:b0", "unread", "g:c0", "g:d0"])
        #expect(out[2] == .unread(count: 3))
        #expect(RoomUnread.label(3) == "3 new")
    }

    @Test func myOwnNewMessagesAreNeverUnread() {
        let items: [RoomItem] = [group("a", kit, at: [10]), group("b", .me, at: [20])]
        #expect(RoomUnread.insert(into: items, seenAt: 15) == items)
    }

    @Test func noSeenTimeOrNothingNewShowsNoDivider() {
        let items: [RoomItem] = [group("a", kit, at: [10])]
        #expect(RoomUnread.insert(into: items, seenAt: nil) == items)
        #expect(RoomUnread.insert(into: items, seenAt: 10) == items)
        #expect(RoomUnread.insert(into: items, seenAt: 50) == items)
    }

    @Test func aGroupThatStraddlesTheSeenTimeSplitsThereAndTheFirstPartKeepsItsId() {
        let items: [RoomItem] = [group("a", kit, at: [10, 20, 30])]
        let out = RoomUnread.insert(into: items, seenAt: 15)
        #expect(out.map(\.id) == ["g:a0", "unread", "g:a1"])
        #expect(out[1] == .unread(count: 2))
    }

    @Test func aTaskOrNoteAfterTheSeenTimeCountsAsOne() {
        let card = RoomItem.system(RoomSystemLine(id: "task:1", at: 30, text: "T", jobId: nil, buttons: []))
        let out = RoomUnread.insert(into: [group("a", kit, at: [10]), card], seenAt: 15)
        #expect(out.map(\.id) == ["g:a0", "unread", "task:1"])
        #expect(out[1] == .unread(count: 1))
    }

    @Test func theRoomIsReadUpToItsNewestThing() {
        #expect(RoomUnread.seenUpTo([.day(id: "d", label: "Today"), group("a", kit, at: [10, 40])]) == 40)
        #expect(RoomUnread.seenUpTo([]) == nil)
    }

    // MARK: Tap opens the chat at the turn

    @Test func aDucksMessageOpensItsChatAtTheTurnItCameFrom() {
        var m = message(by: kit)
        #expect(PondClick.target(message: m) == .duck("s1"))
        m.turnId = "t14"
        #expect(PondClick.target(message: m) == .turn(duck: "s1", turnId: "t14"))
        #expect(PondOpenTarget.turn(duck: "s1", turnId: "t14").duck == "s1")
    }

    @Test func aPersonsMessageOpensTheDuckItWentToAtThatTurn() {
        var m = message(by: .person("Anya"))
        #expect(PondClick.target(message: m) == nil)
        m.goesTo = "s2"; m.turnId = "t3"
        #expect(PondClick.target(message: m) == .turn(duck: "s2", turnId: "t3"))
    }

    @Test func aTaskCardOpensItsDucksChatAtTheTurnItBeganIn() {
        var card = RoomTaskCard(taskId: "j", title: "T", state: .done, stateLabel: "Done", opens: "s1", discussion: [], excluded: [], canDrop: false)
        #expect(PondClick.open(task: card) == .duck("s1"))
        card.opensTurn = "t9"
        #expect(PondClick.open(task: card) == .turn(duck: "s1", turnId: "t9"))
        card.opens = nil
        #expect(PondClick.open(task: card) == nil)
    }

    @Test func turnIdsComeBareFromEitherSpelling() {
        #expect(RoomTurnId.bare("s1:t14", session: "s1") == "t14")
        #expect(RoomTurnId.bare("t14", session: "s1") == "t14")
        #expect(RoomTurnId.bare("t14", session: "") == "t14")
    }

    @Test func replyQuotesOneLineAndMentionsTheDuckByName() throws {
        let sage = RoomMessageAuthor.duck(threads[0], sessionId: "s1", fallbackName: "Chat title", agent: nil)
        let reply = try #require(RoomRowPlan.reply(to: sage, quoting: "\r\n  The build passed. \r\n Details below."))
        #expect(reply.quote == "The build passed.")
        #expect(reply.mention == "@Sage 2")
        let draft = reply.insertingMention(in: "How long did it take?", replacing: nil)
        #expect(draft == "@Sage 2 How long did it take?")
        #expect(reply.messageText(draft) == "> “The build passed.”\n\n@Sage 2 How long did it take?")
    }

    @Test func replyToAPersonShortensLongQuotesAtACharacterBoundary() throws {
        let emoji = "👩🏽‍💻"
        let text = String(repeating: emoji, count: 95)
        let reply = try #require(RoomRowPlan.reply(to: .person("Anya Rao"), quoting: text))
        #expect(reply.quote == String(repeating: emoji, count: 89) + "…")
        #expect(reply.insertingMention(in: "", replacing: nil) == "@Anya Rao ")
        #expect(RoomMention.active(in: reply.insertingMention(in: "", replacing: nil)) == nil)
    }

    @Test func replyingToAnotherBubbleReplacesThePreviousMentionAndKeepsTheDraft() throws {
        let first = try #require(RoomRowPlan.reply(to: .person("Anya"), quoting: "First"))
        let second = try #require(RoomRowPlan.reply(to: .person("Sam"), quoting: "Second"))
        let draft = first.insertingMention(in: "I have a question.", replacing: nil)
        #expect(first.insertingMention(in: draft, replacing: first) == draft)
        #expect(second.insertingMention(in: draft, replacing: first) == "@Sam I have a question.")
        #expect(second.insertingMention(in: "@Anyabelle is ready.", replacing: first) == "@Sam @Anyabelle is ready.")
    }

    @Test func quotedMentionsStayInTheQuoteAndReplyingAgainQuotesTheNewMessage() throws {
        let reply = try #require(RoomRowPlan.reply(to: .person("Anya"), quoting: "I checked with @Dot 2"))
        let text = reply.messageText("@Anya Thanks!")
        #expect(text == "> “I checked with ＠Dot 2”\n\n@Anya Thanks!")
        #expect(RoomRowPlan.reply(to: .person("Sam"), quoting: text)?.quote == "@Anya Thanks!")
    }

    @Test func replyRequiresAnotherSenderAndNonemptyText() {
        #expect(RoomRowPlan.reply(to: .me, quoting: "My message") == nil)
        #expect(RoomRowPlan.reply(to: .person("Anya"), quoting: " \r\n\t ") == nil)
    }

    @Test func momentsAreOneCompactLine() {
        #expect(RoomMoment.line(name: "Ruby 2", verb: "finished", summary: "Released Greenroom 1.8.5") == "Ruby 2 finished \u{00B7} Released Greenroom 1.8.5")
        #expect(RoomMoment.line(name: "Ruby 2", verb: "took it", summary: "") == "Ruby 2 took it")
        #expect(RoomMoment.line(name: "A", verb: "finished", summary: "line one\nline two") == "A finished \u{00B7} line one")
        #expect(RoomMoment.line(name: "A", verb: "finished", summary: String(repeating: "x", count: 200)).count < 120)
        #expect(RoomMoment.foldLabel(name: "Ruby 2", updates: 4) == "Ruby 2 \u{00B7} 4 updates")
        #expect(RoomMoment.foldLabel(name: "Ruby 2", updates: 1) == "Ruby 2 \u{00B7} 1 update")
    }

    @Test func aDuckOpensBySessionThenByName() {
        #expect(PondClick.duck(session: "s1", name: "Whoever", threads: threads) == .duck("s1"))
        #expect(PondClick.duck(session: nil, name: "Dot 2", threads: threads) == .duck("s2"))
        #expect(PondClick.duck(session: nil, name: "Anya", threads: threads) == nil)
        #expect(PondClick.duck(session: "", name: nil, threads: threads) == nil)
    }

    @Test func aNoteOpensItsSenderAndItsReceiver() {
        let note = RoomHandoff(fromSessionId: "s1", from: "Sage 2", agent: nil, to: "Dot 2", body: "hi")
        #expect(PondClick.sender(of: note, threads: threads) == .duck("s1"))
        #expect(PondClick.receiver(of: note, threads: threads) == .duck("s2"))
        let anon = RoomHandoff(fromSessionId: nil, from: "Dot 2", agent: nil, to: nil, body: "hi")
        #expect(PondClick.receiver(of: anon, threads: threads) == nil)
        #expect(PondClick.sender(of: anon, threads: threads) == .duck("s2"))
    }

    @Test func theHoverPillIsAnOverlayThatNeverChangesARowsHeight() {
        for content in [22.0, 66.0, 400.0] {
            for first in [true, false] {
                let base = RoomRowPlan.rowHeight(content: content, first: first, hover: false, pill: false)
                #expect(RoomRowPlan.rowHeight(content: content, first: first, hover: true, pill: true) == base)
                #expect(RoomRowPlan.rowHeight(content: content, first: first, hover: false, pill: true) == base)
                let pad = first ? RoomRowPlan.rowPad : RoomRowPlan.continuationPad
                #expect(base == content + pad * 2)
            }
        }
        #expect(RoomRowPlan.barLayoutHeight == 0)
        // Its place is fixed: top-right, overlapping the row's top edge, reaching only into the gap above (never the previous
        // row's text), the same whether the row is hovered or not.
        #expect(RoomRowPlan.pillOffsetY == -RoomRowPlan.pillRaise && RoomRowPlan.pillRaise > 0)
        #expect(RoomRowPlan.pillClearsPreviousRow)
        #expect(RoomRowPlan.pillIntoRow > 0 && RoomRowPlan.pillHeight == RoomRowPlan.barHeight + 4)
        #expect(RoomRowPlan.pillTextSize >= 12)
        #expect(RoomRowPlan.barOpacity(hover: false, focusWithin: false) == 0)
        #expect(RoomRowPlan.barOpacity(hover: true, focusWithin: false) == 1)
        #expect(RoomRowPlan.barOpacity(hover: false, focusWithin: true) == 1)
    }

    @Test func aContinuationRowsTimeIsInTheAvatarGutterOnHover() {
        #expect(RoomRowPlan.timeOpacity(first: false, hover: true) == 1)
        #expect(RoomRowPlan.timeOpacity(first: false, hover: false) == 0)
        #expect(RoomRowPlan.gutterTimeSize >= 11 && RoomRowPlan.gutterTimeTop >= RoomRowPlan.continuationPad)
    }

    @Test func theFirstMessageOfAGroupAlwaysShowsItsTimeBesideTheName() {
        #expect(RoomRowPlan.showsTimeBesideName(index: 0))
        #expect(!RoomRowPlan.showsTimeBesideName(index: 1))
        #expect(RoomRowPlan.timeOpacity(first: true, hover: false) == 0)  // the gutter time is only for continuation rows
    }

    @Test(arguments: [
        (true, Int64(0), true), (true, Int64(60_000), true), (true, Int64(5 * 60_000 - 1), true), (true, Int64(5 * 60_000), true),
        (true, Int64(5 * 60_000 + 1), false), (true, Int64(60 * 60_000), false),
        (false, Int64(0), false), (false, Int64(1000), false),
    ])
    func oneAuthorWithinFiveMinutesGroups(sameAuthor: Bool, gapMs: Int64, groups: Bool) {
        #expect(RoomRowPlan.continuesGroup(sameAuthor: sameAuthor, gapMs: gapMs) == groups)
    }

    @Test func runRowsSitTighterThanGroups() {
        #expect(RoomRowPlan.leadAbove(index: 0) == RoomRowPlan.groupLead)
        #expect(RoomRowPlan.leadAbove(index: 1) == 0)
    }

    @Test func aDucksHeadingIsItsNameOpenOrClosedNeverTheChatTitle() {
        for isOpen in [true, false] {
            let t = RoomThread(sessionId: "s1", title: "Fix the login bug", agent: "claude", state: .idle, name: "Kiwi", isOpen: isOpen)
            let a = RoomMessageAuthor.duck(t, sessionId: "s1", fallbackName: t.title, agent: "claude")
            #expect(a.name == "Kiwi")
            #expect(t.heading == "Kiwi")
        }
    }

    @Test func theOverflowMenuOpensTheDuck() {
        let kit = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Kit", agent: nil)
        #expect(RoomRowPlan.openMenuLabel(for: kit, canOpen: true) == "Open Kit")
        #expect(RoomRowPlan.openMenuLabel(for: .me, canOpen: true) == "Open Duck")
        #expect(RoomRowPlan.openMenuLabel(for: kit, canOpen: false) == nil)
    }
}

@Suite struct RoomRowTargetsTests {
    private let duck = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Sage 2", agent: nil)

    @Test func clickTargetsBySenderKind() {
        typealias P = RoomRowPlan
        // Only a Duck's name and avatar open its chat, and only when there is a chat.
        for part in P.ClickPart.allCases {
            let expected: P.ClickResult = (part == .name || part == .avatar) ? .openChat : .nothing
            #expect(P.click(part, sender: .duck, canOpen: true) == expected)
            #expect(P.click(part, sender: .duck, canOpen: false) == .nothing)
            for sender in [P.Sender.person, .you, .system] {
                #expect(P.click(part, sender: sender, canOpen: true) == .nothing)
            }
        }
        #expect(P.sender(of: duck) == .duck && P.sender(of: .person("Anya")) == .person && P.sender(of: .me) == .you)
    }

    /// Regression: a click focused the row and the focus border + pill stayed after the pointer left (Monu 6:01 PM row stuck lit).
    @Test func pointerFocusIsReleasedOnExitButKeyboardFocusStays() {
        typealias P = RoomRowPlan
        #expect(P.releasesFocusOnExit(pointerInside: false, rowFocused: true, focusedByPointer: true))
        #expect(!P.releasesFocusOnExit(pointerInside: false, rowFocused: true, focusedByPointer: false))
        #expect(!P.releasesFocusOnExit(pointerInside: true, rowFocused: true, focusedByPointer: true))
        #expect(!P.releasesFocusOnExit(pointerInside: false, rowFocused: false, focusedByPointer: true))
    }

    @Test func pillShowsOnHoverOrFocusWithinAndTakesNoHeight() {
        typealias P = RoomRowPlan
        #expect(!P.pillVisible(hover: false, rowFocused: false, barFocused: false))
        #expect(P.pillVisible(hover: true, rowFocused: false, barFocused: false))
        #expect(P.pillVisible(hover: false, rowFocused: true, barFocused: false))
        #expect(P.pillVisible(hover: false, rowFocused: false, barFocused: true))
        let h = [false, true].flatMap { hv in [false, true].map { pill in P.rowHeight(content: 40, first: false, hover: hv, pill: pill) } }
        #expect(Set(h).count == 1)
    }

    @Test func focusStepsWithinARunAndFallsThroughAtTheEnds() {
        typealias P = RoomRowPlan
        #expect(P.moveFocus(from: 0, count: 3, .down) == 1)
        #expect(P.moveFocus(from: 2, count: 3, .up) == 1)
        #expect(P.moveFocus(from: 0, count: 3, .up) == nil)
        #expect(P.moveFocus(from: 2, count: 3, .down) == nil)
        #expect(P.moveFocus(from: 0, count: 0, .down) == nil)
        #expect(P.escape(from: .bar(1)) == .row)
        #expect(P.escape(from: .row) == .row)
        #expect(P.escape(from: nil) == nil)
        #expect(!P.rowKeyActivates)
    }

    @Test func voiceOverActionsFollowThePillThenOpen() {
        typealias P = RoomRowPlan
        #expect(P.voiceOverActions(actions: [.reply, .makeTask, .copy], openLabel: "Open Sage 2").map(\.name) == ["Reply", "Make task", "Copy", "Open Sage 2"])
        #expect(P.voiceOverActions(actions: [.copy], openLabel: nil) == [.copy])
        #expect(P.voiceOverActions(actions: [.copy], openLabel: "Open Duck") == [.copy, .open("Open Duck")])
    }

    @Test func voiceOverLabelHasSenderFullTimeAndText() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let at: Int64 = 1_700_000_000_000 // 2023-11-14 22:13 UTC
        let gb = Locale(identifier: "en_GB")
        let now = Date(timeIntervalSince1970: 1_700_000_000)
        #expect(RoomRowPlan.voiceOverLabel(name: "Anya", at: at, text: " Ship it ", now: now, calendar: cal, locale: gb) == "Anya, Today 22:13: Ship it")
        #expect(RoomRowPlan.voiceOverLabel(name: "Anya", at: at, text: "", now: now, calendar: cal, locale: gb) == "Anya, Today 22:13")
        let later = Date(timeIntervalSince1970: 1_700_000_000 + 3 * 86_400)
        #expect(RoomRowPlan.fullTime(at, now: later, calendar: cal, locale: gb) == "Tue 14 Nov 22:13")
    }
}
