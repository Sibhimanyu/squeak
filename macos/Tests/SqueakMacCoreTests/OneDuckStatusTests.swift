import Foundation
import Testing
@testable import SqueakMacCore

/// A Duck whose turn finished while one Duckling still runs used to read three ways at once: "Working · writing" on its
/// tab, "Ready · 1 duckling running" in the composer, and a Duck stall banner. The tab, the composer and the stall strip
/// now read the one daemon `chatStatus`, so they cannot disagree.
@Suite struct OneDuckStatusTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    private func duck() -> DuckRowAvatar {
        // The roster says "Working": it must not matter.
        DuckRowAvatar(id: "cleo", name: "Cleo", colourSeed: "cleo", presence: .working, presenceLine: "Working", sessionId: "s")
    }

    private func dock(_ status: ChatStatus) -> ChatDock.Resolved {
        ChatDock.resolve(
            drawnState: status.working ? .working : .idle, messages: [], awaitingApproval: false, backgroundCount: 0,
            backgroundWaiting: false, hostStatus: status.working ? "working" : "idle", hostBackgroundCount: nil, optimistic: false,
            hostOwnsState: true, hasStopRoute: true,
            activity: [], model: nil,
            ducklings: DucklingSet(running: status.ducklingsRunning), chatStatus: status, now: now)
    }

    /// One row per daemon status: the three surfaces' words for it.
    @Test func theThreeSurfacesAgree() {
        let silent = ChatStatus.StalledDuckling(taskId: "t1", title: "Review", since: nil)
        let table: [(String, ChatStatus, tab: String, ready: String?, stall: String?)] = [
            ("turn open", ChatStatus(working: true, busy: true, recent: true), "Working \u{00B7} writing notes", nil, nil),
            ("turn done, one Duckling", ChatStatus(working: false, busy: true, recent: true, turnOpen: false, ducklingsRunning: 1),
             "Ready \u{00B7} 1 duckling running", "Ready \u{00B7} 1 duckling running", nil),
            ("turn done, silent Duckling", ChatStatus(working: false, busy: true, recent: true, turnOpen: false, ducklingsRunning: 1, stalledDuckling: silent),
             "Ready \u{00B7} 1 duckling running", "Ready \u{00B7} 1 duckling running", "Review: no progress for 3 min"),
            ("turn open, silent", ChatStatus(working: true, busy: true, needsYou: .init(reason: .stalled), recent: true),
             "Needs you", nil, "No progress for 3 min"),
        ]
        for (name, status, tab, ready, stall) in table {
            #expect(PondTabStatus.line(for: duck(), status: status, activity: "Writing notes\u{2026}") == tab, "\(name): tab")
            let resolved = dock(status)
            #expect(resolved.readyLine == ready, "\(name): composer")
            #expect(resolved.working == status.working, "\(name): working row")
            #expect(StallStrip.of(chatStatus: status, stall: nil, canKeepWaiting: true, now: now)?.text == stall, "\(name): stall")
        }
    }

    @Test func theStepLabelShowsOnlyWhileTheTurnIsOpen() {
        let open = ChatStatus(working: true, busy: true, recent: true)
        let closed = ChatStatus(working: true, busy: true, recent: true, turnOpen: false)
        #expect(PondTabStatus.line(for: duck(), status: open, activity: "Writing\u{2026}") == "Working \u{00B7} writing")
        #expect(PondTabStatus.line(for: duck(), status: closed, activity: "Writing\u{2026}") == "Working")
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

    /// The status of a tab, a dock and a stall strip is the daemon's: none reads a local live state, the roster's presence
    /// or the open chat's step feed to decide it.
    @Test func statusSourcesDoNotReadLiveStateOrRosterPresence() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMacCore/Policy")
        let banned = [#"\bliveState\b"#, #"\.presence\b"#, #"\bmodel\.activity\b"#, #"\.activity\s*==\s*\.working"#]
        for file in ["PondWorkspaceStrip.swift", "ChatDock.swift", "StallStrip.swift"] {
            let text = try String(contentsOf: root.appendingPathComponent(file), encoding: .utf8)
            // PondTabStatus lives in PondWorkspaceStrip.swift: only its enum is scanned there.
            let scanned = file == "PondWorkspaceStrip.swift" ? String(text[text.range(of: "public enum PondTabStatus")!.lowerBound...]) : text
            for line in scanned.split(separator: "\n") where !line.trimmingCharacters(in: .whitespaces).hasPrefix("//") {
                for pattern in banned { #expect(line.range(of: pattern, options: .regularExpression) == nil, "\(file): \(line)") }
            }
        }
    }
}
