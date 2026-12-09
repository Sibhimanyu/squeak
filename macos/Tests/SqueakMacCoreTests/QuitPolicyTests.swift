import Foundation
import Testing
@testable import SqueakMacCore

@Suite("QuitPolicy")
struct QuitPolicyTests {
    @Test func sigtermQuitIsARealQuitEvenWithWindowsOpen() {
        #expect(QuitPolicy.decide(explicitQuit: false, systemQuit: false, updating: false, hasAppWindows: true, signalQuit: true) == .quit)
    }

    @Test func cmdQWithWindowClosesWindowsOnly() {
        #expect(QuitPolicy.decide(explicitQuit: false, systemQuit: false, updating: false, hasAppWindows: true) == .closeWindows)
    }

    @Test func explicitQuitAlwaysQuits() {
        for windows in [true, false] {
            #expect(QuitPolicy.decide(explicitQuit: true, systemQuit: false, updating: false, hasAppWindows: windows) == .quit)
        }
    }

    @Test func updateAlwaysQuits() {
        for windows in [true, false] {
            #expect(QuitPolicy.decide(explicitQuit: false, systemQuit: false, updating: true, hasAppWindows: windows) == .quit)
        }
    }

}

@Suite("Update restore")
struct UpdateRestoreTests {
    @Test func usableOnlyAfterVersionChangeAndRecent() {
        let now = Date()
        let m = UpdateRestoreMarker(fromVersion: "2.2.0", window: .conversation, savedAt: now.addingTimeInterval(-30))
        #expect(m.usable(currentVersion: "2.3.0", now: now) != nil)
        #expect(m.usable(currentVersion: "2.2.0", now: now) == nil)
        let old = UpdateRestoreMarker(fromVersion: "2.2.0", window: .conversation, savedAt: now.addingTimeInterval(-7200))
        #expect(old.usable(currentVersion: "2.3.0", now: now) == nil)
    }

    @Test func restoreSavedOnlyForRealQuitWithUpdate() {
        #expect(QuitPolicy.shouldSaveRestore(decision: .quit, updating: true, installPending: false))
        #expect(QuitPolicy.shouldSaveRestore(decision: .quit, updating: false, installPending: true))
        #expect(!QuitPolicy.shouldSaveRestore(decision: .quit, updating: false, installPending: false))
        #expect(!QuitPolicy.shouldSaveRestore(decision: .closeWindows, updating: true, installPending: true))
    }
}
