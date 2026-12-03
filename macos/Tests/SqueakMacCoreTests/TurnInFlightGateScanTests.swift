import Foundation
import Testing

/// A gate (something enabled or disabled, send-vs-queue/steer, mid-turn, Open PR, Archive, history actions) must read
/// `isTurnInFlight` / `effectiveTurnInFlight` (`chatStatus.busy`), because `chatStatus.working` is false for a stalled or
/// looping turn that still runs. `isWorkingNow` / `effectiveWorking` only draw the glyph, the word and previews.
/// This scans the gate-bearing view files; every remaining read is an explicit drawing line below.
@Suite struct TurnInFlightGateScanTests {
    static let gateFiles = [
        "QuickComposer.swift", "ChatExtrasViews.swift", "WorkbenchCentre.swift", "HistoryViews.swift", "PopupSession.swift",
        "CommandPaletteView.swift", "SessionDetailView.swift", "WorkbenchSidebar.swift",
    ]

    /// (file, trimmed line prefix) of the reads that only draw.
    static let drawing: [(String, String)] = [
        // The timeline/dock state word (`drawnState`) draws the working row; the gate twin is `liveInFlight`.
        ("SessionDetailView.swift", "private var liveWorking: Bool"),
        ("SessionDetailView.swift", "private var shownState: SessionState"),
        ("SessionDetailView.swift", "private var dockStatus"),
        ("SessionDetailView.swift", "liveWorking && !session.chatStatus.working"),
        // Turn footers and the message row's agent glyph draw only.
        ("SessionDetailView.swift", "private var footers:"),
        ("SessionDetailView.swift", "message: m, agentName: agent"),
        // The tab's spinner/mark draws; it gates nothing.
        ("WorkbenchCentre.swift", "let running = s.isWorkingNow"),
        // Sidebar running dots draw only.
        ("WorkbenchSidebar.swift", "running: mainRow.chats.contains"),
        ("WorkbenchSidebar.swift", "running: workspace.chats.contains"),
    ]

    static func offending(_ file: String, _ line: String) -> Bool {
        let t = line.trimmingCharacters(in: .whitespaces)
        if t.hasPrefix("//") { return false }
        guard t.contains("isWorkingNow") || t.contains("effectiveWorking") || t.contains("liveWorking") else { return false }
        return !drawing.contains { $0.0 == file && t.hasPrefix($0.1) }
    }

    @Test func gateFilesReadTurnInFlight() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        var bad: [String] = []
        for file in Self.gateFiles {
            let text = try String(contentsOf: root.appendingPathComponent(file), encoding: .utf8)
            for (i, line) in text.split(separator: "\n", omittingEmptySubsequences: false).enumerated() where Self.offending(file, String(line)) {
                bad.append("\(file):\(i + 1)")
            }
        }
        #expect(bad.isEmpty, "A gate must read isTurnInFlight / effectiveTurnInFlight, not isWorkingNow / effectiveWorking: \(bad)")
    }

    @Test func theScanTellsGatesFromDrawing() {
        #expect(Self.offending("QuickComposer.swift", "if target?.isWorkingNow == true {"))
        #expect(Self.offending("ChatExtrasViews.swift", "model.effectiveWorking(session)"))
        #expect(!Self.offending("QuickComposer.swift", "if target?.isTurnInFlight == true {"))
        #expect(!Self.offending("WorkbenchCentre.swift", "        let running = s.isWorkingNow"))
    }
}
