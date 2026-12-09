import SqueakCore
import XCTest
@testable import SqueakUI

final class SmartSearchTests: XCTestCase {
    private var calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "UTC")!
        calendar.firstWeekday = 2
        return calendar
    }()
    /// Wednesday 2026-11-04, 15:00 UTC.
    private let now = Date(timeIntervalSince1970: 1_793_804_400)

    private func chat(_ key: String, _ state: String = "finished", repo: String = "storefront", branch: String = "main", agent: String = "claude",
                      title: String? = nil, message: String? = nil, ago hours: Double = 1) -> PhoneSnapshot.Session {
        let at = ISO8601DateFormatter().string(from: now.addingTimeInterval(-hours * 3600))
        var s = PhoneSnapshot.Session(key: key, conductorSessionId: key, label: "\(repo) · \(branch)", agent: agent, state: state,
                                      lastActivityAt: at, detail: nil, git: nil, contextPercent: nil, turnId: "t", message: message,
                                      choices: nil, title: title ?? key)
        s.pond = .init(id: repo, name: repo)
        return s
    }

    private func keys(_ query: String, _ sessions: [PhoneSnapshot.Session]) -> [String] {
        let parsed = SmartSearch.parse(query)
        return SmartSearch.results(parsed, active: sessions, older: [], now: now, calendar: calendar).active.map(\.key)
    }

    func testStateSynonymsAndPhrases() {
        XCTAssertEqual(SmartSearch.parse("needs you").tokens, [.state(.needsYou)])
        XCTAssertEqual(SmartSearch.parse("Need You").tokens, [.state(.needsYou)])
        for word in ["waiting", "blocked", "question"] { XCTAssertEqual(SmartSearch.parse(word).tokens, [.state(.needsYou)], word) }
        for word in ["working", "running"] { XCTAssertEqual(SmartSearch.parse(word).tokens, [.state(.working)], word) }
        for word in ["unread", "done", "finished"] { XCTAssertEqual(SmartSearch.parse(word).tokens, [.state(.done)], word) }
        for word in ["error", "failed"] { XCTAssertEqual(SmartSearch.parse(word).tokens, [.state(.error)], word) }
        XCTAssertEqual(SmartSearch.parse("idle").tokens, [.state(.idle)])
        XCTAssertTrue(SmartSearch.parse("needs you").terms.isEmpty, "the phrase is one token, not two words")
    }


    func testFoldingIgnoresCaseAndDiacritics() {
        let list = [chat("a", title: "Café menu"), chat("b", title: "Other")]
        XCTAssertEqual(keys("CAFE", list), ["a"])
        XCTAssertEqual(keys("café", list), ["a"])
    }

    func testFreeTextWordsAreAllRequiredAcrossFields() {
        let list = [
            chat("a", repo: "storefront", branch: "fix-login", title: "Payments", message: "I rewrote the retry loop"),
            chat("b", repo: "storefront", branch: "main", title: "Payments", message: "nothing"),
        ]
        XCTAssertEqual(keys("payments retry", list), ["a"], "title and last message together")
        XCTAssertEqual(keys("payments fix-login", list), ["a"], "branch")
        XCTAssertEqual(keys("storefront", list).sorted(), ["a", "b"], "project")
        XCTAssertEqual(keys("payments zebra", list), [])
    }


    func testStatesAreAnOrAndKindsAreAnAnd() {
        let list = [chat("w", "working", agent: "claude"), chat("d", "finished", agent: "codex"), chat("e", "error", agent: "claude"),
                    chat("n", "awaiting_input", agent: "codex")]
        XCTAssertEqual(Set(keys("working done", list)), ["w", "d"])
        XCTAssertEqual(Set(keys("working done codex", list)), ["d"])
        XCTAssertEqual(Set(keys("blocked", list)), ["n"])
        XCTAssertEqual(Set(keys("failed claude", list)), ["e"])
    }

    func testProjectPrefixAndExactChip() {
        let list = [chat("a", repo: "storefront"), chat("b", repo: "store-admin"), chat("c", repo: "api")]
        XCTAssertEqual(Set(keys("project:store", list)), ["a", "b"])
        XCTAssertEqual(Set(keys("in:sto in:ap", list)), ["a", "b", "c"])
        let chip = SmartQuery().adding([.project("api")])
        XCTAssertEqual(SmartSearch.results(chip, active: list, older: [], now: now, calendar: calendar).active.map(\.key), ["c"])
    }


    func testMatchesAreNewestFirstActiveBeforeEarlier() {
        let active = [chat("a1", ago: 5), chat("a2", ago: 1), chat("a3", ago: 3)]
        let older = [chat("o1", ago: 50), chat("o2", ago: 40)]
        let results = SmartSearch.results(SmartSearch.parse("claude"), active: active, older: older, now: now, calendar: calendar)
        XCTAssertEqual(results.active.map(\.key), ["a2", "a3", "a1"])
        XCTAssertEqual(results.older.map(\.key), ["o2", "o1"])
    }



}
