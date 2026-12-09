import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct RelaunchWatchdogTests {
    /// A temp app bundle with a version, stub `open` (touches a marker) and stub `pgrep` (exit code chosen).
    private struct Rig {
        let dir: URL
        var app: URL { dir.appendingPathComponent("Squeak.app") }
        var marker: URL { dir.appendingPathComponent("opened") }
        var token: URL { dir.appendingPathComponent("token") }
        var log: URL { dir.appendingPathComponent("watchdog.log") }

        init(version: String) throws {
            dir = FileManager.default.temporaryDirectory.appendingPathComponent("watchdog-\(UUID().uuidString)")
            try FileManager.default.createDirectory(at: app.appendingPathComponent("Contents"), withIntermediateDirectories: true)
            try setVersion(version)
        }

        func setVersion(_ version: String) throws {
            let plist = ["CFBundleShortVersionString": version] as NSDictionary
            plist.write(to: app.appendingPathComponent("Contents/Info.plist"), atomically: true)
        }

        func stub(_ name: String, body: String) throws -> String {
            let url = dir.appendingPathComponent(name)
            try "#!/bin/sh\n\(body)\n".write(to: url, atomically: true, encoding: .utf8)
            try FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: url.path)
            return url.path
        }

        /// Runs the script for a pid that is already gone; returns whether `open` was called.
        /// `installerJob`/`installerProcess` say whether Sparkle's installer is still there (launchctl knows the job, or
        /// `pgrep` finds an `Autoupdate`); by default it is, so the cases that predate the early reopen keep their meaning.
        /// `logLines` is what the stub `log show` prints.
        func run(oldVersion: String, appRunning: Bool, limit: Int = 2, grace: Int = 0, armed: Bool = true, pid: Int32 = 999_999, waitForQuit: Int = 300,
                 installerJob: Bool = true, installerProcess: Bool = false, absent: Int = 3, logLines: String = "") throws -> Bool {
            if armed { FileManager.default.createFile(atPath: token.path, contents: Data()) }
            let open = try stub("open-stub", body: "echo opened >> '\(marker.path)'")
            let pgrep = try stub("pgrep-stub", body: appRunning ? "exit 0" : "exit 1")
            let installerPgrep = try stub("installer-pgrep-stub", body: installerProcess ? "exit 0" : "exit 1")
            let launchctl = try stub("launchctl-stub", body: installerJob ? "exit 0" : "exit 113")
            let logshow = try stub("log-stub", body: "cat <<'EOF'\n\(logLines)\nEOF")
            let process = Process()
            process.executableURL = URL(fileURLWithPath: "/bin/sh")
            process.arguments = RelaunchWatchdog.arguments(pid: pid, appPath: app.path, version: oldVersion, limit: limit, grace: grace,
                                                           token: token.path, log: log.path, waitForQuit: waitForQuit)
            process.environment = ["SQUEAK_OPEN": open, "SQUEAK_PGREP": pgrep, "SQUEAK_RETRY_DELAY": "0", "PATH": "/usr/bin:/bin",
                                   "SQUEAK_LAUNCHCTL": launchctl, "SQUEAK_LOGSHOW": logshow, "SQUEAK_INSTALLER_PGREP": installerPgrep,
                                   "SQUEAK_INSTALLER_ABSENT": String(absent)]
            try process.run()
            process.waitUntilExit()
            return FileManager.default.fileExists(atPath: marker.path)
        }

        var opens: Int { ((try? String(contentsOf: marker, encoding: .utf8)) ?? "").split(separator: "\n").count }
        var logText: String { (try? String(contentsOf: log, encoding: .utf8)) ?? "" }
    }

    @Test func reopensAfterTheInstallChangedTheVersionAndNothingReopenedIt() throws {
        let rig = try Rig(version: "2.12.1")
        #expect(try rig.run(oldVersion: "2.11.11", appRunning: false))
    }

    @Test func leavesItAloneWhenSparkleAlreadyReopenedTheApp() throws {
        let rig = try Rig(version: "2.12.1")
        #expect(try !rig.run(oldVersion: "2.11.11", appRunning: true))
    }

    @Test func reopensTheOldAppWhenTheInstallNeverHappened() throws {
        let rig = try Rig(version: "2.11.11")
        // Same version for the whole limit: the install failed, so the app still comes back.
        #expect(try rig.run(oldVersion: "2.11.11", appRunning: false, limit: 2))
    }

    @Test func doesNotReopenAnAppThatIsRunningEvenWhenTheInstallFailed() throws {
        let rig = try Rig(version: "2.11.11")
        #expect(try !rig.run(oldVersion: "2.11.11", appRunning: true, limit: 2))
    }

    @Test func aDisarmedAttemptNeverReopensEvenWhenTheAppIsGone() throws {
        // The install failed, the app kept running and the attempt was disarmed; the person quit later.
        let rig = try Rig(version: "2.11.11")
        #expect(try !rig.run(oldVersion: "2.11.11", appRunning: false, armed: false))
        #expect(rig.logText.contains("disarmed"))
    }

    @Test func opensASecondTimeWhenTheFirstOpenDidNotStartTheApp() throws {
        let rig = try Rig(version: "2.12.1")
        #expect(try rig.run(oldVersion: "2.11.11", appRunning: false))
        #expect(rig.opens == 2)
    }

    @Test func givesUpWaitingWhenTheAppNeverQuits() throws {
        // A live pid (this test process) and a 1 s wait: the attempt was abandoned, nothing is opened.
        let rig = try Rig(version: "2.11.11")
        #expect(try !rig.run(oldVersion: "2.11.11", appRunning: false, pid: ProcessInfo.processInfo.processIdentifier, waitForQuit: 1))
        #expect(rig.logText.contains("never quit"))
    }

    // MARK: A failed installer is not waited out

    @Test func waitsWhileTheInstallerJobIsStillThere() throws {
        let rig = try Rig(version: "2.12.24")
        // launchctl knows the job for the whole (short) limit: only the last resort reopens.
        #expect(try rig.run(oldVersion: "2.12.24", appRunning: false, limit: 4, installerJob: true, absent: 2))
        #expect(!rig.logText.contains("installer finished without installing"))
        #expect(rig.logText.contains("no relaunch within 4s"))
    }

    @Test func aSuccessfulInstallOpensOnceAndIsNotTreatedAsAFailure() throws {
        // Version changed and the installer is gone, as after a good install: the normal path, one open.
        let rig = try Rig(version: "2.12.25")
        FileManager.default.createFile(atPath: rig.token.path, contents: Data())
        let open = try rig.stub("open-stub", body: "echo opened >> '\(rig.marker.path)'")
        let pgrep = try rig.stub("pgrep-stub", body: "[ -e '\(rig.marker.path)' ]")
        let launchctl = try rig.stub("launchctl-stub", body: "exit 113")
        let installerPgrep = try rig.stub("installer-pgrep-stub", body: "exit 1")
        let logshow = try rig.stub("log-stub", body: "echo 'Error: should not be asked'")
        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/bin/sh")
        process.arguments = RelaunchWatchdog.arguments(pid: 999_999, appPath: rig.app.path, version: "2.12.24", limit: 10, grace: 0, token: rig.token.path, log: rig.log.path)
        process.environment = ["SQUEAK_OPEN": open, "SQUEAK_PGREP": pgrep, "SQUEAK_RETRY_DELAY": "0", "PATH": "/usr/bin:/bin", "SQUEAK_LAUNCHCTL": launchctl,
                               "SQUEAK_LOGSHOW": logshow, "SQUEAK_INSTALLER_PGREP": installerPgrep, "SQUEAK_INSTALLER_ABSENT": "1"]
        try process.run(); process.waitUntilExit()
        #expect(rig.opens == 1)
        #expect(!rig.logText.contains("without installing"))
        #expect(!rig.logText.contains("installer:"))
    }

}
