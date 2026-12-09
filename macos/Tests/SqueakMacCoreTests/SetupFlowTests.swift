import XCTest
@testable import SqueakMacCore

final class SetupFlowTests: XCTestCase {
    private let both = AgentDetection(claudeCode: true, codex: true, hostApp: false)

    private func facts(
        service: SetupServiceFact = .running, hooks: HooksStatus? = nil, detection: AgentDetection? = nil,
        signedIn: Bool = false, phone: Bool = false, busy: Bool = false
    ) -> SetupFlowFacts {
        SetupFlowFacts(
            setup: SetupFacts(service: service, hooks: hooks, hostInstalled: false),
            detection: detection ?? both, hasActiveSession: false, signedIn: signedIn, phonePaired: phone, connectBusy: busy)
    }

    private let installed = HooksStatus(state: .installed, claude: .init(settingsFound: true, hooksInstalled: true),
                                        codex: .init(agentsFound: true, askFormat: true))

    func testRequiredStagesGateContinue() {
        let down = SetupFlow(facts(service: .notInstalled))
        XCTAssertFalse(down.canContinue(.service)); XCTAssertFalse(down.canDismiss(.service))
        XCTAssertFalse(down.canContinue(.agents))
        let upNoHooks = SetupFlow(facts(hooks: HooksStatus(state: .missing)))
        XCTAssertTrue(upNoHooks.canContinue(.service))
        XCTAssertTrue(upNoHooks.canContinue(.agents)) // hooks belong to the external-agent add-ons
        XCTAssertTrue(SetupFlow(facts(hooks: installed)).canContinue(.agents))
        for s in [SetupStage.welcome, .account, .phone, .done] { XCTAssertTrue(down.canContinue(s)); XCTAssertTrue(down.canDismiss(s)) }
    }

    func testNoAgentsExplainsAndStillContinues() {
        let f = SetupFlow(facts(hooks: HooksStatus(state: .missing), detection: AgentDetection()))
        XCTAssertEqual(f.agentsFound, [])
        guard case .failed(let text) = f.hooksRow.state else { return XCTFail("expected a failed row") }
        XCTAssertTrue(text.contains("Install Claude Code or Codex"))
        XCTAssertTrue(f.canContinue(.agents))
        XCTAssertNil(f.nextConnectAction(attempted: []))
        XCTAssertTrue(f.isDone(.agents)) // hooks are optional now
    }

    func testFreshStartsAtWelcomeThenService() {
        // A signed-out first launch signs in first (invited-first, see InvitedFirstTests); signed in, it opens at Welcome.
        XCTAssertEqual(SetupFlow(facts(service: .notInstalled)).startStage, .account)
        XCTAssertEqual(SetupFlow(facts(service: .notInstalled, signedIn: true)).startStage, .welcome)
        let started = SetupFlow(facts(service: .notInstalled), progress: SetupProgress(started: true))
        XCTAssertEqual(started.startStage, .service)
    }

    func testReturningUserNeverSeesSetup() {
        let f = SetupFlow(facts(hooks: installed))
        XCTAssertTrue(f.isReturning)
        XCTAssertEqual(f.startStage, .done)
        let finished = SetupFlow(facts(service: .notInstalled), progress: SetupProgress(finished: true))
        XCTAssertEqual(finished.startStage, .done)
    }

    func testResumeAtTheRightStage() {
        var progress = SetupProgress(started: true)
        // Service up, no hooks: hooks are optional now, so it resumes at Your account.
        let f = SetupFlow(facts(hooks: HooksStatus(state: .missing)), progress: progress)
        XCTAssertEqual(f.startStage, .account)
        // Required steps remembered done, account skipped: resumes at Your phone.
        progress.completed = ["service", "agents"]; progress.skipped = ["account"]
        let g = SetupFlow(facts(service: .notInstalled), progress: progress)
        XCTAssertEqual(g.state(.account), .skipped)
        XCTAssertEqual(g.startStage, .phone)
        progress.skipped = ["account", "phone"]
        XCTAssertEqual(SetupFlow(facts(service: .notInstalled), progress: progress).startStage, .done)
        // Signed in on the web already: Account is done without a press.
        let signed = SetupFlow(facts(hooks: HooksStatus(state: .missing), signedIn: true), progress: SetupProgress(completed: ["service", "agents"], started: true))
        XCTAssertEqual(signed.startStage, .phone)
    }

    func testOldStageNamesAreIgnoredSoOldRunsResumeFromFacts() {
        XCTAssertEqual(SetupProgress.clean(["connect", "firstWin", "away", "iphone", "account", "service"]), ["account", "service"])
        let old = SetupProgress(skipped: SetupProgress.clean(["away"]), completed: SetupProgress.clean(["connect"]), started: true)
        XCTAssertEqual(SetupFlow(facts(service: .notInstalled), progress: old).startStage, .service)
    }

    func testCompletedStageStaysDoneWhenFactsChange() {
        let f = SetupFlow(facts(phone: false), progress: SetupProgress(completed: ["phone"]))
        XCTAssertEqual(f.state(.phone), .done)
        XCTAssertTrue(SetupFlow(facts(signedIn: true)).newlyCompleted.contains("account"))
        XCTAssertFalse(SetupFlow(facts(signedIn: true), progress: SetupProgress(completed: ["account"])).newlyCompleted.contains("account"))
    }

    func testSkippedOnlyForOptionalStages() {
        let f = SetupFlow(facts(service: .notInstalled), progress: SetupProgress(skipped: ["service", "account"]))
        XCTAssertEqual(f.state(.service), .todo)
        XCTAssertEqual(f.state(.account), .skipped)
    }

    func testAutoRunOrderAndStopsOnFailure() {
        let notRunning = SetupFlow(facts(service: .notInstalled))
        XCTAssertEqual(notRunning.nextConnectAction(attempted: []), .service)
        XCTAssertNil(notRunning.nextConnectAction(attempted: [.service]))
        let hooksNext = SetupFlow(facts(hooks: HooksStatus(state: .missing)))
        XCTAssertNil(hooksNext.nextConnectAction(attempted: [.service])) // never installs hooks by itself
        XCTAssertNil(hooksNext.nextConnectAction(attempted: [.hooks]))
        XCTAssertNil(SetupFlow(facts(hooks: HooksStatus(state: .missing), busy: true)).nextConnectAction(attempted: []))
        let failed = SetupFlow(facts(service: .failed("Port 8477 is taken.")))
        XCTAssertEqual(failed.serviceRow.state, .failed("Port 8477 is taken."))
    }

}

final class PermissionFlowTests: XCTestCase {
}


final class SetupCardProgressTests: XCTestCase {
}
