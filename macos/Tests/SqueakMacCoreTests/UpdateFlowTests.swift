import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct UpdateFlowTests {
    private let t0 = Date(timeIntervalSince1970: 1_000_000)
    private func at(_ s: TimeInterval) -> Date { t0.addingTimeInterval(s) }

    private func flow(after events: [UpdateFlow.Event] = []) -> UpdateFlow {
        var f = UpdateFlow()
        f.autoRetries = UpdateFlow.retryDelays.count   // these tests are about what shows once the automatic tries are spent
        for e in events { f.handle(e, now: t0) }
        return f
    }

    // MARK: Checking

    @Test func aLateIdleReportDoesNotEndAFreshCheck() {
        var f = UpdateFlow()
        f.handle(.checkRequested(sparkle: .idle), now: t0)
        f.handle(.checkBegan(userInitiated: true), now: t0)
        #expect(f.handle(.sparkleBecameIdle, now: at(0.1)).isEmpty)
        #expect(f.phase == .checking)
        f.handle(.noUpdate, now: at(0.5))
        #expect(f.phase == .upToDate)
    }

    @Test func aPersonsCheckThatFailsIsTold() {
        var f = flow(after: [.checkRequested(sparkle: .idle)])
        f.handle(.failed(stage: .check, reason: "Can't reach the server", userInitiated: true), now: at(2))
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.reason == "Can't reach the server")
    }

    // MARK: Busy and attach (a press is never a silent no-op)

    @Test func installWhileSparkleIsBusyQueuesAndShowsDownloading() {
        var f = flow(after: [.updateFound(version: "2.12.22")])
        let cmds = f.handle(.installRequested(sparkle: .busy), now: t0)
        #expect(cmds.isEmpty)
        #expect(f.phase == .downloading(version: "2.12.22", progress: nil))
        #expect(f.pendingInstall && f.waitingForSparkle)
    }

    @Test func installWhileSparkleIsBusyTimesOutInsteadOfWaitingForever() {
        var f = flow(after: [.updateFound(version: "2.12.22")])
        f.handle(.installRequested(sparkle: .busy), now: t0)
        #expect(f.tick(now: at(180)) == [.cancelSession, .endAttempt])
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.stage == .download && failure.version == "2.12.22")
    }

    @Test func aSessionThatEndsBeforeTheUpdateIsReadyIsRetriedOnceThenFails() {
        var f = flow(after: [.updateFound(version: "2.12.22")])
        f.handle(.installRequested(sparkle: .idle), now: t0)
        f.handle(.downloadBegan(version: "2.12.22"), now: at(1))
        #expect(f.handle(.sparkleBecameIdle, now: at(2)) == [.startCheck])
        #expect(f.handle(.sparkleBecameIdle, now: at(3)) == [.endAttempt])
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.reason == UpdateFlowCopy.sessionEnded)
    }

    // MARK: Download, extract, ready

    @Test func aDownloadFailureShowsTheFailureWithBothRecoveries() {
        var f = flow(after: [.updateFound(version: "2.12.22"), .downloadBegan(version: "2.12.22")])
        #expect(f.handle(.failed(stage: .download, reason: "The update couldn't be downloaded.", userInitiated: false), now: at(1)) == [.endAttempt])
        #expect(UpdateFlowCopy.actions(f.phase) == [.tryAgain, .downloadManually, .dismiss])
    }

    // MARK: Restart to update

    @Test func restartInstallsAndTimesOutAtOneTwentySeconds() {
        var f = flow(after: [.staged(version: "2.12.22")])
        #expect(f.handle(.restartRequested(canInstallNow: true), now: at(10)) == [.installNow])
        #expect(f.phase == .installing(version: "2.12.22"))
        #expect(f.tick(now: at(129)).isEmpty)
        #expect(f.tick(now: at(130)) == [.endAttempt])
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.stage == .install && failure.version == "2.12.22")
    }

    @Test func relaunchingHasItsOwnTwoMinuteLimit() {
        var f = flow(after: [.staged(version: "2.12.22")])
        f.handle(.restartRequested(canInstallNow: true), now: t0)
        f.handle(.willRelaunch, now: at(30))
        #expect(f.phase == .relaunching(version: "2.12.22"))
        #expect(f.deadline == at(150))
        #expect(f.tick(now: at(150)) == [.endAttempt])
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.stage == .relaunch)
    }

    @Test func restartWithADeadInstallerFailsInsteadOfDoingNothing() {
        var f = flow(after: [.staged(version: "2.12.22")])
        #expect(f.handle(.restartRequested(canInstallNow: false), now: at(1)) == [.endAttempt])
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.reason == UpdateFlowCopy.installerGone)
    }

    @Test func aSecondPressOnRestartWhileInstallingDoesNothing() {
        var f = flow(after: [.staged(version: "2.12.22")])
        f.handle(.restartRequested(canInstallNow: true), now: t0)
        #expect(f.handle(.restartRequested(canInstallNow: true), now: at(1)).isEmpty)
        #expect(f.handle(.installRequested(sparkle: .busy), now: at(1)).isEmpty)
    }

    @Test func tryAgainAfterAFailedInstallRunsTheInstallerAgainWhenItIsStillThere() {
        var f = flow(after: [.staged(version: "2.12.22")])
        f.handle(.restartRequested(canInstallNow: true), now: t0)
        _ = f.tick(now: at(200))
        #expect(f.handle(.retryRequested(sparkle: .busy, canInstallNow: true), now: at(201)) == [.installNow])
        #expect(f.phase == .installing(version: "2.12.22"))
        #expect(f.deadline == at(321))
    }

    @Test func aLaunchOnTheOldVersionAfterRestartIsAFailureNamingTheTarget() {
        var f = UpdateFlow()
        f.handle(.restartDidNotApply(target: "2.12.22", running: "2.12.21", installerReason: "disk full"), now: t0)
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.stage == .relaunch)
        #expect(failure.reason.contains("2.12.22") && failure.reason.contains("didn't install"))
        #expect(f.knownVersion == "2.12.22")
    }

    @Test func aFirstDenialRetriesByItselfAndSaysSoCalmly() {
        var f = UpdateFlow()
        let cmds = f.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24"), now: t0)
        #expect(cmds == [.scheduleInstallRetry(after: 10)])
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(failure.calm)
        #expect(failure.reason == "Your Mac's security software held the update back. Trying again in 10 s (attempt 2 of 4).")
        #expect(UpdateFlowCopy.actions(f.phase) == [.tryNow, .later])
        #expect(UpdateFlowCopy.primaryAction(f.phase) == .tryNow)
        #expect(!f.inPlaceInstallDenied)
        // Later attempts wait longer.
        #expect(f.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24", attempts: 2), now: at(20)) == [.scheduleInstallRetry(after: 30)])
        #expect(f.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24", attempts: 3), now: at(60)) == [.scheduleInstallRetry(after: 120)])
        guard case .failed(let third) = f.phase else { return }
        #expect(third.reason.contains("Trying again in 2 min (attempt 4 of 4)."))
    }

    @Test func theRetryWaitEndsInAnInPlaceInstallNotADownload() {
        var f = UpdateFlow()
        f.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24"), now: t0)
        let cmds = f.handle(.installRetryDue(sparkle: .idle, canInstallNow: false), now: at(10))
        #expect(cmds == [.startCheck])
        #expect(f.phase == .downloading(version: "2.12.25", progress: nil))
        #expect(!f.installRetryPending)
        // A due timer after Later, or after Try now, does nothing.
        var g = UpdateFlow()
        g.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24"), now: t0)
        g.handle(.dismissRequested, now: at(1))
        #expect(g.handle(.installRetryDue(sparkle: .idle, canInstallNow: true), now: at(10)).isEmpty)
        #expect(g.phase == .available(version: "2.12.25"))
        // With the staged update still there the retry is Sparkle's own install, not a new download.
        var h = UpdateFlow()
        h.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24"), now: t0)
        #expect(h.handle(.installRetryDue(sparkle: .idle, canInstallNow: true), now: at(10)) == [.installNow])
    }

    @Test func whenEveryTryFailsTryAgainLeadsAndTheDownloadIsSecondary() {
        var f = UpdateFlow()
        let cmds = f.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24", attempts: 4), now: t0)
        #expect(cmds.isEmpty)
        guard case .failed(let failure) = f.phase else { Issue.record("not failed"); return }
        #expect(!failure.calm)
        #expect(failure.reason.contains("after 4 tries"))
        #expect(UpdateFlowCopy.actions(f.phase) == [.tryAgain, .downloadUpdate, .openAppManagement, .dismiss])
        #expect(UpdateFlowCopy.primaryAction(f.phase) == .tryAgain)
        #expect(UpdateFlowCopy.label(.downloadUpdate) == "Download and install by hand")
        #expect(f.inPlaceInstallDenied)
        f.handle(.dismissRequested, now: at(1))
        #expect(UpdateFlowCopy.actions(f.phase, inPlaceDenied: true) == [.install, .downloadUpdate])
        #expect(UpdateFlowCopy.primaryAction(f.phase, inPlaceDenied: true) == .install)
    }

    @Test func aDenialIsForOneVersionOnly() {
        var f = UpdateFlow()
        f.handle(.restartDidNotApply(target: "2.12.25", running: "2.12.24", attempts: 4), now: t0)
        f.handle(.dismissRequested, now: at(1))
        #expect(f.inPlaceInstallDenied)
        f.handle(.updateFound(version: "2.12.26"), now: at(2))
        #expect(!f.inPlaceInstallDenied && f.inPlaceAttempts == 0)
        #expect(UpdateFlowCopy.actions(f.phase, inPlaceDenied: f.inPlaceInstallDenied) == [.install])
    }

}

@Suite struct UpdateFlowCopyTests {
}

@Suite struct UpdateLogTests {
    private func temp() -> URL { FileManager.default.temporaryDirectory.appendingPathComponent("updlog-\(UUID().uuidString)/updates.log") }

}

@Suite struct UpdateRestartMarkerTests {
    private let now = Date(timeIntervalSince1970: 2_000_000)

    @Test func aRestartThatLeftTheVersionAloneDidNotApply() {
        let m = UpdateRestoreMarker(fromVersion: "2.12.21", window: .none, savedAt: now.addingTimeInterval(-60), restartAttempt: true, restartTarget: "2.12.22")
        #expect(m.restartDidNotApply(currentVersion: "2.12.21", now: now))
        #expect(!m.restartDidNotApply(currentVersion: "2.12.22", now: now))
    }

    @Test func relaunchIsNeverOfferedAfterAQuitThePersonChose() {
        #expect(QuitPolicy.shouldRelaunchAfterUpdate(explicitQuit: false, userQuit: false))
        #expect(!QuitPolicy.shouldRelaunchAfterUpdate(explicitQuit: true, userQuit: false))
        #expect(!QuitPolicy.shouldRelaunchAfterUpdate(explicitQuit: false, userQuit: true))
    }
}

@Suite struct UpdateFlowExtrasTests {
    private let t0 = Date(timeIntervalSince1970: 1_000_000)

}

@Suite struct UpdateAutoRecoveryTests {
    private let t0 = Date(timeIntervalSince1970: 1_000_000)

    private func downloading() -> UpdateFlow {
        var f = UpdateFlow()
        f.handle(.updateFound(version: "2.0.1"), now: t0)
        f.handle(.installRequested(sparkle: .awaitingChoice), now: t0)
        return f
    }

    @Test func aFailedDownloadRetriesByItselfWithGrowingWaits() {
        var f = downloading()
        var waits: [TimeInterval] = []
        for _ in 0..<3 {
            let cmds = f.handle(.failed(stage: .download, reason: "x", userInitiated: true), now: t0)
            guard case .scheduleRetry(let d)? = cmds.last else { Issue.record("no retry"); return }
            waits.append(d)
            #expect({ if case .downloading = f.phase { true } else { false } }())
            f.handle(.autoRetryDue(sparkle: .idle), now: t0)
        }
        #expect(waits == [5, 20, 60])
    }

    @Test func aStagedUpdateResetsTheRetryBudget() {
        var f = downloading()
        f.handle(.failed(stage: .download, reason: "x", userInitiated: true), now: t0)
        f.handle(.autoRetryDue(sparkle: .idle), now: t0)
        f.handle(.staged(version: "2.0.1"), now: t0)
        #expect(f.autoRetries == 0)
    }

}

@Suite("Release notes")
struct ReleaseNotesTests {
    @Test func escapedMarkupStaysText() {
        #expect(ReleaseNotes.bullets(fromHTML: "<ul><li>a &lt;b&gt; c</li></ul>") == ["a <b> c"])
    }
}

@Suite("Update alert")
struct UpdateAlertTests {
    @Test func badgeFollowsUpdateAndSwitch() {
        #expect(UpdateAlert.badgeShown(available: "2.7.0", ready: nil, switchOn: true))
        #expect(UpdateAlert.badgeShown(available: nil, ready: "2.7.0", switchOn: true))
        #expect(!UpdateAlert.badgeShown(available: nil, ready: nil, switchOn: true))
        #expect(!UpdateAlert.badgeShown(available: "2.7.0", ready: "2.7.0", switchOn: false))
    }

    @Test func notifiesOncePerVersion() {
        func go(_ v: String?, last: String? = nil, skipped: String? = nil, sw: Bool = true, on: Bool = true) -> Bool {
            UpdateAlert.shouldNotify(version: v, lastNotified: last, skipped: skipped, switchOn: sw, notificationsOn: on)
        }
        #expect(go("2.7.0"))
        #expect(go("2.7.1", last: "2.7.0"))
        #expect(!go("2.7.0", last: "2.7.0"))
        #expect(!go("2.7.0", skipped: "2.7.0"))
        #expect(!go("2.7.0", sw: false))
        #expect(!go("2.7.0", on: false))
        #expect(!go(nil))
        #expect(!go(""))
    }

}
