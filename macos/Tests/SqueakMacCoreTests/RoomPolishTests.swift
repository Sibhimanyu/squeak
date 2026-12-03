import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RoomPolishTests {
    // 13: wording of the task card and its Drop undo
    @Test func routingLineIsPlainWords() {
        #expect(RoomTasks.routingText(kind: "duck", name: "Pixel", reason: "related to icon work", state: .working) == "Pixel is on it \u{00B7} related to icon work")
        #expect(RoomTasks.routingText(kind: "duck", name: "Pixel", reason: "", state: .waiting) == "Pixel will take it")
        #expect(RoomTasks.routingText(kind: "duck", name: nil, reason: "", state: .working) == "A duck is on it")
        #expect(RoomTasks.routingText(kind: "hatch", name: nil, reason: "", state: .waiting) == "A new duck will take it")
        #expect(RoomTasks.routingText(kind: "wait", name: nil, reason: "", state: .waiting) == "Waiting for the right moment")
        for kind in ["duck", "wait", "hatch"] {
            #expect(!RoomTasks.routingText(kind: kind, name: "Pixel", reason: "x", state: .working).contains("\u{2192}"))
        }
    }

    @Test func stateWordsAreSentenceCase() {
        for s in [RoomTaskState.waiting, .working, .blocked, .done, .dropped] { #expect(s.label != s.label.uppercased()) }
    }

    @Test func dropUndoWordsAndWindow() {
        #expect(RoomDropUndo.line(title: " Fix login ") == "Dropped \u{201C}Fix login\u{201D}")
        #expect(RoomDropUndo.line(title: "") == "Task dropped")
        #expect(RoomDropUndo.seconds > 0 && RoomDropUndo.seconds <= 10)
    }

    // 14: where the work happens, in plain words
    @Test func placeWordsSpeakNoGit() {
        let words = [
            RoomPlaces.chipText(.stream(workspaceId: "w", branch: "feature/x")), RoomPlaces.chipText(.new(branch: "fix-login")),
            RoomPlaces.branchProblem("a..b", taken: []) ?? "", RoomPlaces.branchProblem("", taken: []) ?? "",
            RoomPlaces.branchProblem("dup", taken: ["dup"]) ?? "",
        ]
        #expect(RoomPlaces.chipText(.stream(workspaceId: "w", branch: "feature/x")) == "Works in feature/x")
        #expect(RoomPlaces.chipText(.new(branch: "fix-login")) == "Works in new stream fix-login")
        for w in words {
            #expect(!w.lowercased().contains("git") && !w.lowercased().contains("branch") && !w.contains("\u{2192}"))
        }
        #expect(RoomPlaces.branchProblem("a..b", taken: []) == "That name can\u{2019}t be used. Try letters, numbers and dashes.")
    }

    // 15: an answered question
    @Test func askAnswerShowsTheChoiceAndWhereItWent() {
        let ask = RoomAsk(question: "Which?", options: [RoomAskOption(letter: "A", text: "Ship it"), RoomAskOption(letter: "B", text: "Wait")])
        #expect(RoomAskAnswer.choice(ask, answer: "B") == "Wait")
        #expect(RoomAskAnswer.choice(ask, answer: "something else") == "something else")
        #expect(RoomAskAnswer.sentLine(name: "Pixel") == "Sent to Pixel")
        #expect(RoomAskAnswer.sentLine(name: " ") == "Sent")
    }

    @Test func failedAnswerRestoresTheCard() {
        #expect(RoomAskAnswer.error(.done) == nil)
        #expect(RoomAskAnswerState.sending(choice: "A").isLocked && RoomAskAnswerState.sent(choice: "A").isLocked)
        #expect(!RoomAskAnswerState.failed("x").isLocked && !RoomAskAnswerState.ready.isLocked)
        #expect(RoomAskAnswer.error(.refused(reason: "already resolved")) == "Couldn\u{2019}t send your answer. already resolved")
        #expect(RoomAskAnswer.error(.failed(reason: "")) == "Couldn\u{2019}t send your answer. Try again.")
        #expect(RoomAskAnswer.error(SendResult.accepted(via: "native")) == nil)
        #expect(RoomAskAnswer.error(SendResult.notSent(reason: "offline")) != nil)
        #expect(RoomAskAnswer.error(SendResult.uncertain(reason: "timeout")) != nil)
        #expect(RoomAskAnswer.error(nil as SendResult?) != nil)
    }

    // 16: long messages expand in place; a picture that failed says so
    @Test func longMessageExpandsInline() {
        let long = (1...40).map { "line \($0)" }.joined(separator: "\n")
        #expect(RoomRowPlan.shown(long, expanded: false).clipped)
        let all = RoomRowPlan.shown(long, expanded: true)
        #expect(!all.clipped && all.shown == long)
        #expect(RoomRowPlan.expandLabel(expanded: false) == "Show more" && RoomRowPlan.expandLabel(expanded: true) == "Show less")
        #expect(RoomRowPlan.shown("short", expanded: false).shown == "short")
    }

    @Test func failedPictureOffersRetry() {
        #expect(RoomPictureWords.retry == "Retry")
    }

    // 17: times follow the person's locale; the comment button resets on typing
    @Test func clockUsesTheLocalesStyle() {
        var cal = Calendar(identifier: .gregorian); cal.timeZone = TimeZone(identifier: "UTC")!
        let at: Int64 = 1_700_000_000_000 // 22:13 UTC
        #expect(RoomRipples.clock(at, calendar: cal, locale: Locale(identifier: "en_GB")) == "22:13")
        let us = RoomRipples.clock(at, calendar: cal, locale: Locale(identifier: "en_US")).replacingOccurrences(of: "\u{202F}", with: " ")
        #expect(us == "10:13 PM")
        let now = Date(timeIntervalSince1970: 1_700_000_000 + 3 * 86_400)
        #expect(RoomRowPlan.fullTime(at, now: now, calendar: cal, locale: Locale(identifier: "en_GB")) == "Tue 14 Nov 22:13")
    }

    @Test func commentSentResetsWhenTypingAgain() {
        #expect(RoomCommentSent.resets(on: "m"))
        #expect(!RoomCommentSent.resets(on: ""))
    }
}
