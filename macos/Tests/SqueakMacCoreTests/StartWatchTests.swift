import Foundation
import Testing

@testable import SqueakMacCore

private func sample(_ t: Double, phase: String? = nil, at: String? = nil, cpu: Double? = nil, alive: Bool = true, loaded: Bool = true,
                    runs: Int? = 1, exit: Int? = nil, healthy: Bool = false, error: String? = nil) -> StartSample {
    StartSample(elapsed: t, healthy: healthy, phase: phase, phaseAt: at, error: error, loaded: loaded, pidAlive: alive,
                cpuSeconds: cpu, runs: runs, lastExit: exit)
}

@Suite struct StartWatchTests {
    @Test func slowFirstStartKeepsWaitingForTenMinutesWhileAdvancing() {
        var w = StartWatch(upgrade: false)
        var t = 0.0
        var cpu = 0.0
        while t < 590 {
            cpu += 1  // security software scanning: the process is busy
            let d = w.observe(sample(t, cpu: cpu))
            guard case .wait = d else { Issue.record("gave up at \(t): \(d)"); return }
            t += 10
        }
        #expect(w.observe(sample(600, cpu: cpu + 1)) == .fail(.timedOut))
    }
    @Test func failedPhaseFailsAtOnceWithItsError() {
        var w = StartWatch(upgrade: false)
        #expect(w.observe(sample(4, phase: "failed", error: "EADDRINUSE")) == .fail(.reported("EADDRINUSE")))
    }
    @Test func crashLoopFails() {
        var w = StartWatch(upgrade: false)
        _ = w.observe(sample(0, runs: 1))
        #expect(w.observe(sample(12, alive: false, runs: 2, exit: 1)) != .fail(.crashLoop))
        #expect(w.observe(sample(24, runs: 3, exit: 1)) == .fail(.crashLoop))
        #expect(StartFailure.crashLoop.isDefinite)
    }
    @Test func nothingRunningAfterBootstrapFails() {
        var w = StartWatch(upgrade: false)
        #expect(w.observe(sample(1, alive: false, loaded: false)) != .fail(.noProcess))  // launchd may lag a moment
        #expect(w.observe(sample(5, alive: false, loaded: false)) == .fail(.noProcess))
        var gone = StartWatch(upgrade: false)
        _ = gone.observe(sample(0, alive: false))
        #expect(gone.observe(sample(40, alive: false)) == .fail(.noProcess))
    }
    @Test func firstInstallTimeoutIsNeverARollbackAndIsNotDefinite() {
        var w = StartWatch(upgrade: false)
        let d = w.observe(sample(601, cpu: 5))
        #expect(d == .fail(.timedOut))
        #expect(!StartFailure.timedOut.isDefinite && !StartFailure.stalled.isDefinite)  // the service is left loaded
    }
    @Test func upgradeTimeoutRollsBack() {
        var w = StartWatch(upgrade: true)
        #expect(w.observe(sample(60, cpu: 1)) != .rollback(.timedOut))
        #expect(w.observe(sample(121, cpu: 2)) == .rollback(.timedOut))
        var f = StartWatch(upgrade: true)
        #expect(f.observe(sample(3, phase: "failed", error: "x")) == .rollback(.reported("x")))
    }
    @Test func healthWins() {
        var w = StartWatch(upgrade: false)
        #expect(w.observe(sample(700, phase: "failed", healthy: true)) == .success)
    }
}

/// A fake that looks at a scripted sequence of samples.
private final class WatchFake: DaemonEffects, @unchecked Sendable {
    var calls: [String] = []
    var samples: [StartSample]
    var starting = false
    let factsValue: DaemonFacts
    var recorded: DaemonFailure?
    init(facts: DaemonFacts, samples: [StartSample]) { factsValue = facts; self.samples = samples }
    func gatherFacts(userRequested: Bool) async -> DaemonFacts { var f = factsValue; f.userRequested = userRequested; return f }
    func currentVersionDirectory() -> String? { "2.0.0+aaa" }
    func copyBundle(version: String) throws {}
    func writePlist() throws { calls.append("plist") }
    func removePlist() { calls.append("removePlist") }
    func switchCurrent(to version: String) throws {}
    func bootstrap() async -> Bool { calls.append("bootstrap"); return true }
    func bootout() async { calls.append("bootout") }
    func kickstart() async -> Bool { calls.append("kickstart"); return true }
    func waitHealthy() async -> Bool { false }
    func prune(keeping: Set<String>) {}
    func setFailedVersion(_ version: String?) {}
    func recordFailure(_ failure: DaemonFailure?) { recorded = failure }
    func startSample(elapsed: Double) async -> StartSample? {
        var s = samples.isEmpty ? SqueakSampleLast : samples.removeFirst()
        s.elapsed = elapsed
        return s
    }
    func isStarting() async -> Bool { starting }
}
private let SqueakSampleLast = StartSample(elapsed: 0, cpuSeconds: nil)

@Suite struct StartRunnerTests {
    private let root = "/s/daemon"
    private func facts(plist: [String]? = nil, installed: String? = nil, bundled: String = "2.0.0+bbb") -> DaemonFacts {
        DaemonFacts(plistArguments: plist, installedVersion: installed, bundledVersion: bundled, supportDaemonRoot: root)
    }
    private var managed: [String] { ["\(root)/current/node", "\(root)/current/dist/squeak/cli.js", "start"] }

    @Test func firstInstallThatNeverAnswersKeepsItsPlistAndStaysLoaded() async {
        let seq = (0..<400).map { StartSample(elapsed: 0, phase: "database", phaseAt: "\($0)") }
        let fx = WatchFake(facts: facts(), samples: seq)
        let s = await DaemonInstallerRunner(effects: fx).reconcile(userRequested: true)
        if case .failed(let why, nil) = s { #expect(why.contains("left running")) } else { Issue.record("expected failed") }
        #expect(!fx.calls.contains("removePlist") && !fx.calls.contains("bootout"))
    }
}

@Suite struct LaunchdParsingTests {
}
