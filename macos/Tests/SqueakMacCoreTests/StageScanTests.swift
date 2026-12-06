import Foundation
import Testing

/// A plain click never opens a tab: only these files may call the explicit pin (`pinPondItem` / `Navigator.pinItem`). Anything else
/// that wants a tab goes through the Stage (`openStage`) or is a pin the person asked for, and is added here with its reason.
@Suite struct StageScanTests {
    typealias Scan = PondsModelEnvironmentScanTests

    /// File -> why it may pin.
    static let pinners: [String: String] = [
        "Navigator.swift": "defines pinItem; openItem pins tools the Stage has no view for, or on ⌘-click",
        "AppModel+Stage.swift": "defines pinPondItem and the Expand fallback for a tool with no Stage view",
        "PondWorkspace.swift": "selectPondTab: a pin already on the strip is selected as a pin",
        "AppModel.swift": "openArtifact(pin: true): a double-click or Open as tab",
        "RailPopoverState.swift": "Expand of a tool the Stage has no view for; a ⌘-click on a toolbar icon or a popout row pins it",
        "AppModel+Pins.swift": "Open as tab and ⌘-click on a Duck: the opt-in pins (ADR 0014)",
        "AppModel+DuckOpen.swift": "a Duck click outside the Room opens the Duck's tab (ADR 0014 amendment); a Member's Duck its read-only tab",
        "ToolPopoutHost.swift": "the popout header's ⋯ \"Open as tab\"",
    ]

    @Test func onlyTheExplicitPinSitesOpenATab() throws {
        var bad: [String] = []
        for url in Scan.swiftFiles() where Self.pinners[url.lastPathComponent] == nil {
            let text = try String(contentsOf: url, encoding: .utf8)
            for (i, line) in text.components(separatedBy: "\n").enumerated() {
                let t = line.trimmingCharacters(in: .whitespaces)
                if t.hasPrefix("//") { continue }
                if line.contains("pinPondItem(") || line.contains(".pinItem(") { bad.append("\(url.lastPathComponent):\(i + 1)") }
            }
        }
        #expect(bad.isEmpty, "A plain click opens the Stage, never a tab; pin sites are listed in StageScanTests.pinners: \(bad)")
    }

    @Test func theRoomCardChipOpensTheStageAndNoLongerDismissesToATab() throws {
        let text = try String(contentsOf: Scan.root.appendingPathComponent("PondRoomView.swift"), encoding: .utf8)
        #expect(text.contains("model.openStage(.roomArtifactChip"))
        #expect(!text.contains("model.openCanvas(pond: key, path: artifact.openPath)"))
    }

    @Test func theWindowsEscAsksTheStageBeforeThePage() throws {
        let text = try String(contentsOf: Scan.root.appendingPathComponent("WindowEscape.swift"), encoding: .utf8)
        #expect(text.contains("stage: stage?.state.escapeState"))
    }
}
