import XCTest
@testable import SqueakCore

final class FastPhoneTests: XCTestCase {
    private func tmp() -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("fast-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    private func doc(_ titles: [String], pond: String = "p1") -> PondThreads {
        PondThreads(pond: pond, total: titles.count, streams: [.init(
            id: "s", name: "Main", main: true,
            threads: titles.enumerated().map { .init(key: "k\($0.offset)", title: $0.element, state: "idle", at: "2026-11-14T10:00:00Z") })])
    }


    func testPondThreadsStayBoundedAndKeepIdsOnRefresh() {
        let store = PondThreadsStore(directory: tmp(), name: "m")
        let base = Date()
        for i in 0..<(PondThreadsStore.maxPonds + 5) { store.record(doc(["t"], pond: "p\(i)"), for: "p\(i)", now: base.addingTimeInterval(Double(i))) }
        XCTAssertNil(store.load("p0"))
        XCTAssertNotNil(store.load("p\(PondThreadsStore.maxPonds + 4)"))
        let ids = store.load("p24")?.threads.map(\.id)
        store.record(doc(["renamed"], pond: "p24"), for: "p24")
        XCTAssertEqual(store.load("p24")?.threads.map(\.id), ids)
        XCTAssertEqual(store.load("p24")?.threads.first?.title, "renamed")
    }




    func testOptimisticArchiveAndRenameRollBackAndReconcile() {
        func session(_ key: String, _ title: String) -> PhoneSnapshot.Session {
            PhoneSnapshot.Session(key: key, conductorSessionId: nil, label: "repo", agent: "claude", state: "idle",
                                  lastActivityAt: "2026-11-14T10:00:00Z", detail: nil, git: nil, contextPercent: nil, turnId: nil,
                                  message: nil, choices: nil, title: title)
        }
        var view = PhoneSnapshot(v: 1, mac: "m", generatedAt: "", duck: .init(blockedCount: 0, workingCount: 0), sessions: [], recent: [])
        view.sessions = [session("a", "A"), session("b", "B"), session("c", "C")]
        view.recent = nil
        var edits = OptimisticEdits()
        edits.archive("a"); edits.rename("b", to: "Bee")
        var shown = edits.apply(to: view)
        XCTAssertEqual(shown.sessions.map(\.key), ["b", "c"])
        XCTAssertEqual(shown.sessions.first?.title, "Bee")
        // Refusal: back as it was, same order.
        edits.rollback("a"); edits.rollback("b")
        XCTAssertEqual(edits.apply(to: view).sessions.map(\.key), ["a", "b", "c"])
        // Confirmation: the Mac's view carries it, so the edit retires.
        edits.archive("a"); edits.rename("b", to: "Bee")
        var confirmed = view
        confirmed.sessions = [session("b", "Bee"), session("c", "C")]
        edits.reconcile(with: confirmed)
        XCTAssertTrue(edits.isEmpty)
        // Never confirmed: dropped after the ttl.
        edits.rename("c", to: "Sea", now: now(-OptimisticEdits.ttl - 1))
        edits.reconcile(with: view)
        shown = edits.apply(to: view)
        XCTAssertEqual(shown.sessions.last?.title, "C")
    }

    func testExpiredEditsAreNotAppliedBeforeReconcile() {
        var view = PhoneSnapshot(v: 1, mac: "m", generatedAt: "", duck: .init(blockedCount: 0, workingCount: 0), sessions: [], recent: [])
        view.sessions = [PhoneSnapshot.Session(key: "a", conductorSessionId: nil, label: "repo", agent: "claude", state: "idle",
                                               lastActivityAt: "2026-11-14T10:00:00Z", detail: nil, git: nil, contextPercent: nil, turnId: nil,
                                               message: nil, choices: nil, title: "A")]
        view.recent = nil
        var edits = OptimisticEdits()
        edits.archive("a", now: now(-OptimisticEdits.ttl - 1))
        XCTAssertEqual(edits.apply(to: view).sessions.map(\.key), ["a"])
    }


    private func now(_ offset: TimeInterval) -> Date { Date().addingTimeInterval(offset) }

}

private final class ManualClock: @unchecked Sendable { var now: TimeInterval = 0 }
