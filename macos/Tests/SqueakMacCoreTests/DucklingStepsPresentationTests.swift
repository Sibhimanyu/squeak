import Foundation
import Testing
@testable import SqueakMacCore

struct DucklingStepsPresentationTests {
    private func agent(title: String = "Compare dropdowns", model: String? = "sonnet") -> Duckling {
        Duckling(id: "t1", title: title, model: model, status: .running)
    }

    @Test func titleLineJoinsTitleAndModel() {
        #expect(DucklingStepsPresentation(agent()).titleLine == "Compare dropdowns · sonnet")
        #expect(DucklingStepsPresentation(agent(model: nil)).titleLine == "Compare dropdowns")
        #expect(DucklingStepsPresentation(agent(title: "  ", model: " ")).titleLine == "Helper")
    }

    @Test func idleThenStoppingThenStopped() {
        var p = DucklingStepsPresentation(agent())
        #expect(p.stopButton(isRunning: true) == .init(label: "Stop", isEnabled: true, failure: nil))
        let ok = p.begin(); #expect(ok)
        #expect(p.stopButton(isRunning: true) == .init(label: "Stopping…", isEnabled: false, failure: nil))
        let again = p.begin(); #expect(!again)
        p.finish(failure: nil)
        #expect(p.stopButton(isRunning: true) == .init(label: "Stopped", isEnabled: false, failure: nil))
        let third = p.begin(); #expect(!third)
    }

    @Test func aFailureShowsTheReasonAndCanBeRetried() {
        var p = DucklingStepsPresentation(agent())
        _ = p.begin()
        p.finish(failure: "This helper cannot be stopped from here.")
        let b = p.stopButton(isRunning: true)
        #expect(b == .init(label: "Stop", isEnabled: true, failure: "This helper cannot be stopped from here."))
        let ok = p.begin(); #expect(ok)
        p.finish(failure: "")
        #expect(p.stopButton(isRunning: true)?.failure == DucklingStepsPresentation.fallbackFailure)
    }

    @Test func stopIsNotOfferedWhenNotRunning() {
        var p = DucklingStepsPresentation(agent())
        #expect(p.stopButton(isRunning: false) == nil)
        p.state = .failed("x")
        #expect(p.stopButton(isRunning: false) == nil)
    }

    @Test func sourceScanRowOpensTheReadOnlyStepsPopover() throws {
        let dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        let row = try String(contentsOf: dir.appendingPathComponent("DucklingProgressRow.swift"), encoding: .utf8)
        #expect(row.contains(".squeakPopover(") && row.contains("DucklingStepsView("))
        let steps = try String(contentsOf: dir.appendingPathComponent("DucklingStepsView.swift"), encoding: .utf8)
        #expect(steps.contains("struct DucklingStepsView"))
        #expect(!steps.contains("TextField") && !steps.contains("TextEditor") && !steps.contains("SecureField"))
    }
}
