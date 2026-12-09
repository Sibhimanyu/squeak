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

    // MARK: Long messages

    @Test func overTwelveLinesEndsWithOpenInChatAndKeepsTheFirstTwelve() {
        let text = (1...20).map { "line \($0)" }.joined(separator: "\n")
        #expect(RoomRowPlan.isLong(text))
        let clip = RoomRowPlan.clip(text)
        #expect(clip.clipped)
        #expect(clip.shown == (1...12).map { "line \($0)" }.joined(separator: "\n"))
        #expect(RoomRowPlan.openLabel(name: "Kit") == "Open in Kit\u{2019}s chat")
        #expect(RoomRowPlan.openLabel(name: " ") == "Open in chat")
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

    // MARK: Written by Squeak

    // MARK: Unread

    private func group(_ id: String, _ author: RoomMessageAuthor, at times: [Int64]) -> RoomItem {
        .group(RoomMessageGroup(author: author, messages: times.enumerated().map { RoomMessage(id: "\(id)\($0.offset)", at: $0.element, author: author, parts: [.text("x", .normal)]) }))
    }
    private let kit = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Kit", agent: nil)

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

    @Test func replyingToAnotherBubbleReplacesThePreviousMentionAndKeepsTheDraft() throws {
        let first = try #require(RoomRowPlan.reply(to: .person("Anya"), quoting: "First"))
        let second = try #require(RoomRowPlan.reply(to: .person("Sam"), quoting: "Second"))
        let draft = first.insertingMention(in: "I have a question.", replacing: nil)
        #expect(first.insertingMention(in: draft, replacing: first) == draft)
        #expect(second.insertingMention(in: draft, replacing: first) == "@Sam I have a question.")
        #expect(second.insertingMention(in: "@Anyabelle is ready.", replacing: first) == "@Sam @Anyabelle is ready.")
    }

    @Test func replyRequiresAnotherSenderAndNonemptyText() {
        #expect(RoomRowPlan.reply(to: .me, quoting: "My message") == nil)
        #expect(RoomRowPlan.reply(to: .person("Anya"), quoting: " \r\n\t ") == nil)
    }

}

@Suite struct RoomRowTargetsTests {
    private let duck = RoomMessageAuthor.duck(nil, sessionId: "s1", fallbackName: "Sage 2", agent: nil)

}
