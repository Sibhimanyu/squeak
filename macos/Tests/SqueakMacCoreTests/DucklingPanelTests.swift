import Foundation
import Testing
@testable import SqueakMacCore

struct DucklingPanelTests {
    private let chip = Duckling(id: "t", title: "Scan", model: "Sonnet 5.5", status: .running, startedAt: Date(timeIntervalSince1970: 0))
    private static func step(_ text: String) -> DaemonActivity.Step {
        try! JSONDecoder().decode(DaemonActivity.Step.self, from: Data(#"{"kind":"tool","text":"\#(text)"}"#.utf8))
    }
    private func panel(_ d: DucklingDetail, chip: Duckling? = nil) -> DucklingPanelModel {
        DucklingPanelModel.make(result: .success(d), chip: chip ?? self.chip)
    }

    @Test func stepsFirstThenReportThenBrief() {
        let step = Self.step("Read a.swift")
        let p = panel(DucklingDetail(id: "t", status: "done", brief: "Do it", steps: [step], report: "All good"))
        #expect(p.parts == [.steps, .report, .brief])
        #expect(panel(DucklingDetail(id: "t", status: "running", brief: "Do it", steps: [step])).parts == [.steps, .brief])
        #expect(panel(DucklingDetail(id: "t", status: "running")).parts == [.steps])
        #expect(DucklingPanelModel.make(result: nil, chip: chip).parts == [.steps])
    }

    // Shapes from a live chat: a background `Bash` whose detail carries the command's output tail and exit code.
    private static let shellJSON = #"""
    {"id":"toolu_sh","kind":"shell","title":"Wait up to 5 min for the appcast to show 1.9.1","status":"running",
     "brief":"for i in $(seq 1 30); do grep -q \"1.9.1)\" && break; done","steps":[],
     "output":{"text":"poll 1\npoll 2","truncated":true,"exists":true},"exitCode":null}
    """#

    @Test func aBackgroundCommandShowsOutputAndTheCommandNotSteps() throws {
        let d = try JSONDecoder().decode(DucklingDetail.self, from: Data(Self.shellJSON.utf8))
        let p = panel(d, chip: Duckling(id: "toolu_sh", kind: .shell, title: "Wait", status: .running))
        #expect(p.kind == .shell)
        #expect(p.parts == [.output, .command])
        #expect(p.stepsEmptyText == nil)
        #expect(p.output?.text == "poll 1\npoll 2" && p.outputEmptyText == nil)
        #expect(p.statusLine == "Running")
    }

}
