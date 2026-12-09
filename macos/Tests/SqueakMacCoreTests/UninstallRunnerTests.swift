import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct UninstallRunnerTests {
    static let plan = #"{"event":"plan","dryRun":true,"keepData":false,"steps":[{"id":"conductor","title":"Hand Conductor back","detail":"Reset the relay","needsAdmin":false,"items":["relay"]},{"id":"admin","title":"Admin","detail":"sudoers","needsAdmin":true,"items":["/etc/sudoers.d/squeak"]}]}"#

    @Test func parsesPlan() {
        guard case .plan(let p)? = UninstallLine.parse(Self.plan) else { Issue.record("no plan"); return }
        #expect(p.dryRun && !p.keepData && p.steps.count == 2)
        #expect(p.steps[1].needsAdmin && p.steps[1].items == ["/etc/sudoers.d/squeak"])
    }

    @Test func failingAdminStepAndOkFalse() {
        let lines = [
            Self.plan,
            #"{"event":"step","id":"admin","status":"start"}"#,
            "noise",
            #"{"event":"step","id":"admin","status":"failed","note":"Administrator permission was cancelled."}"#,
            #"{"event":"done","ok":false,"restartConductor":false,"appToTrash":"/Applications/Squeak.app","offMac":[]}"#,
        ]
        let r = UninstallRunner.result(lines: lines, exitCode: 1)
        #expect(r.steps.count == 2 && r.steps[1].status == .failed)
        #expect(r.steps[1].note == "Administrator permission was cancelled.")
        #expect(r.done?.ok == false && !r.ok && r.failure == nil)
    }

    @Test func doneWithRestartAndOffMacLinks() {
        let line = #"{"event":"done","ok":true,"restartConductor":true,"appToTrash":"/Applications/Squeak.app","offMac":[{"title":"Telegram bot","detail":"Delete via BotFather","url":"https://t.me/BotFather"},{"title":"iPhone app","detail":"Delete it"}]}"#
        let r = UninstallRunner.result(lines: [line], exitCode: 0)
        #expect(r.ok && r.done?.restartHost == true)
        #expect(r.done?.appToTrash == "/Applications/Squeak.app")
        #expect(r.done?.offMac[0].url == "https://t.me/BotFather" && r.done?.offMac[1].url == nil)
    }

    @Test func nonzeroExitWithoutDoneIsFailure() {
        let r = UninstallRunner.result(lines: ["garbage"], exitCode: 2)
        #expect(!r.ok && r.failure != nil && r.done == nil)
    }

}
