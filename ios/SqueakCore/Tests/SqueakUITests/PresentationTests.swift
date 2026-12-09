import SqueakCore
import XCTest
@testable import SqueakUI

final class PresentationTests: XCTestCase {
    private func session(state: String, steps: [String] = [], label: String = "storefront · payment-retries", title: String? = "Payment retry logic") -> PhoneSnapshot.Session {
        .init(key: "k", conductorSessionId: "id", label: label, agent: "claude", state: state, lastActivityAt: "2026-10-19T10:00:00Z",
              detail: nil, git: nil, contextPercent: nil, turnId: "t", message: nil, choices: nil,
              activity: steps.isEmpty ? nil : .init(total: steps.count, steps: steps.map { .init(kind: "tool", text: $0) }),
              title: title)
    }



    func testAFinishedChatThatAsksIsNeedsYouInEveryListAndKeepsItsReply() {
        var asking = session(state: "finished")
        asking.asks = "Want me to open a PR?"
        let plain = session(state: "finished")
        XCTAssertEqual(Presentation.status(asking), .init(text: "Waiting for your answer", tone: .needsYou))
        XCTAssertEqual(Presentation.status(plain), .init(text: "Finished", tone: .done))
        XCTAssertEqual(Presentation.ask(asking), "Want me to open a PR?")
        XCTAssertTrue(Presentation.inFilter(asking, .needsYou))
        XCTAssertFalse(Presentation.inFilter(asking, .done))
        XCTAssertTrue(Presentation.inFilter(plain, .done))
        XCTAssertEqual(Presentation.needsYouCount([asking, plain]), 1)
        XCTAssertLessThan(Presentation.rank(asking), Presentation.rank(plain))
        // It is idle, so the phone may answer it; a blocked chat it may not.
        XCTAssertNil(Presentation.replyBlock(asking))
        XCTAssertNotNil(Presentation.replyBlock(session(state: "awaiting_input")))
        // A question only counts while the chat is finished.
        var moved = session(state: "working")
        moved.asks = "Stale?"
        XCTAssertFalse(moved.needsYou)
    }

    func testAFailureReasonIsOnlyForAnErroredChat() {
        func with(_ state: String, _ failure: String?) -> PhoneSnapshot.Session {
            .init(key: "k", conductorSessionId: "id", label: "squeak · deps", agent: "claude", state: state, lastActivityAt: "2026-10-19T10:00:00Z",
                  detail: nil, git: nil, contextPercent: nil, turnId: "t", message: nil, choices: nil, failure: failure)
        }
        XCTAssertEqual(Presentation.failureReason(with("error", "API Error: SSL certificate hostname mismatch\nmore")),
                       "API Error: SSL certificate hostname mismatch")
        XCTAssertNil(Presentation.failureReason(with("error", nil)))
        XCTAssertNil(Presentation.failureReason(with("idle", "stale")))
    }


    #if os(iOS) // Connection lives in iOS-only HomeView.swift; `swift test` also runs on the Mac.
    func testTheConnectionBarOnlyShowsWhenSomethingIsWrong() {
        let now = Date()
        let json = #"{"v":1,"mac":"Mac","generatedAt":"2026-10-19T08:00:00Z","duck":{"blockedCount":0,"workingCount":0},"sessions":[]}"#
        let snapshot = try! JSONDecoder().decode(PhoneSnapshot.self, from: Data(json.utf8))
        XCTAssertTrue(Connection.read(snapshot: snapshot, problem: nil, demo: false, lastFetch: now.addingTimeInterval(-10), mac: .answering, now: now).healthy)
        XCTAssertFalse(Connection.read(snapshot: snapshot, problem: "down", demo: false, lastFetch: now, now: now).healthy)
        XCTAssertFalse(Connection.read(snapshot: nil, problem: nil, demo: false, now: now).healthy)
    }

    func testAnAsleepMacIsNotShownAsConnectedThoughTheServerAnswers() {
        // Heresay r_iGq-9fy2nmPGmsfv: the lid shut, the Mac slept, and the phone kept saying "Synced just now".
        let now = Date()
        let json = #"{"v":1,"mac":"Mac","generatedAt":"2026-10-19T08:00:00Z","duck":{"blockedCount":0,"workingCount":0},"sessions":[]}"#
        let snapshot = try! JSONDecoder().decode(PhoneSnapshot.self, from: Data(json.utf8))
        let asleep = Connection.read(snapshot: snapshot, problem: nil, demo: false, lastFetch: now,
                                     mac: .silent(since: now.addingTimeInterval(-37 * 60)), now: now)
        XCTAssertFalse(asleep.healthy)
        XCTAssertEqual(asleep.text, "Mac not answering, maybe asleep · last heard 37m ago")
        XCTAssertTrue(Connection.read(snapshot: snapshot, problem: nil, demo: false, lastFetch: now, mac: .answering, now: now).healthy)
        XCTAssertTrue(Connection.read(snapshot: snapshot, problem: nil, demo: false, lastFetch: now, mac: .checking, now: now).healthy)
        XCTAssertFalse(Connection.read(snapshot: snapshot, problem: nil, demo: false, lastFetch: now, mac: .unknown, now: now).healthy)
    }
    #endif






    func testMessageReadingTakesOptionsOutOfProse() {
        let choices = PhoneSnapshot.Choices(question: "How should failures be retried?",
            options: [.init(letter: "A", title: "Retry"), .init(letter: "B", title: "Customer retries")], recommended: "A")
        let message = "I added a check.\n\n**How should failures be retried?**\n\n**A) Retry.** Three attempts.\n\n**B) Customer retries.** Keep checkout.\n\nBoth are safe."
        let reading = Presentation.read(message: message, choices: choices)
        XCTAssertEqual(reading.before, ["I added a check."])
        XCTAssertEqual(reading.after, ["Both are safe."])
        XCTAssertEqual(reading.details["A"], "Three attempts.")
    }


}
