import Foundation
import Testing
@testable import SqueakMacCore

/// A Duck whose turn finished while one Duckling still runs used to read three ways at once: "Working · writing" on its
/// tab, "Ready · 1 duckling running" in the composer, and a Duck stall banner. The composer and the stall strip read the one
/// daemon `chatStatus`, so they cannot disagree (the tab is gone: a Duck is never a tab).
@Suite struct OneDuckStatusTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func dock(_ status: ChatStatus) -> ChatDock.Resolved {
        ChatDock.resolve(
            drawnState: status.working ? .working : .idle, messages: [], awaitingApproval: false, backgroundCount: 0,
            backgroundWaiting: false, hostStatus: status.working ? "working" : "idle", hostBackgroundCount: nil, optimistic: false,
            hostOwnsState: true, hasStopRoute: true,
            activity: [], model: nil,
            ducklings: DucklingSet(running: status.ducklingsRunning), chatStatus: status, now: now)
    }

    /// One row per daemon status: the two surfaces' words for it.
    @Test func theTwoSurfacesAgree() {
        let silent = ChatStatus.StalledDuckling(taskId: "t1", title: "Review", since: nil)
        let table: [(String, ChatStatus, ready: String?, stall: String?)] = [
            ("turn open", ChatStatus(working: true, busy: true, recent: true), nil, nil),
            ("turn done, one Duckling", ChatStatus(working: false, busy: true, recent: true, turnOpen: false, ducklingsRunning: 1),
             "Ready \u{00B7} 1 duckling running", nil),
            ("turn done, silent Duckling", ChatStatus(working: false, busy: true, recent: true, turnOpen: false, ducklingsRunning: 1, stalledDuckling: silent),
             "Ready \u{00B7} 1 duckling running", "Review: no progress for 3 min"),
            ("turn open, silent", ChatStatus(working: true, busy: true, needsYou: .init(reason: .stalled), recent: true),
             nil, "No progress for 3 min"),
        ]
        for (name, status, ready, stall) in table {
            let resolved = dock(status)
            #expect(resolved.readyLine == ready, "\(name): composer")
            #expect(resolved.working == status.working, "\(name): working row")
            #expect(StallStrip.of(chatStatus: status, stall: nil, canKeepWaiting: true, now: now)?.text == stall, "\(name): stall")
        }
    }

    @Test func aSilentDucklingBannerNamesItAndStopTargetsIt() {
        let status = ChatStatus(
            working: false, busy: true, recent: true, turnOpen: false, ducklingsRunning: 1,
            stalledDuckling: .init(taskId: "t9", title: "Editor page", since: nil))
        let strip = StallStrip.of(chatStatus: status, stall: nil, canKeepWaiting: true, now: now)
        #expect(strip?.text == "Editor page: no progress for 3 min")
        #expect(strip?.target == .duckling(taskId: "t9"))
        #expect(strip?.actions == [.stop, .keepWaiting])
        let duckStall = StallStrip.of(chatStatus: ChatStatus(working: true, busy: true, needsYou: .init(reason: .stalled), recent: true), stall: nil, canKeepWaiting: false, now: now)
        #expect(duckStall?.target == .duck && duckStall?.actions == [.stop])
    }

    /// The status of a dock and a stall strip is the daemon's: none reads a local live state, the roster's presence
    /// or the open chat's step feed to decide it.
    @Test func statusSourcesDoNotReadLiveStateOrRosterPresence() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMacCore/Policy")
        let banned = [#"\bliveState\b"#, #"\.presence\b"#, #"\bmodel\.activity\b"#, #"\.activity\s*==\s*\.working"#]
        for file in ["ChatDock.swift", "StallStrip.swift"] {
            let text = try String(contentsOf: root.appendingPathComponent(file), encoding: .utf8)
            for line in text.split(separator: "\n") where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                for pattern in banned { #expect(line.range(of: pattern, options: .regularExpression) == nil, "\(file): \(line)") }
            }
        }
    }
}
