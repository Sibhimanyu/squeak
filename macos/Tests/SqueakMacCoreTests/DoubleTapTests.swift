import Testing
@testable import SqueakMacCore

@Suite("DoubleTapDetector")
struct DoubleTapDetectorTests {
    private func make() -> DoubleTapDetector { DoubleTapDetector(modifier: .control) }

    /// Presses and releases `flags`, returning whether the release fired.
    private func tap(_ d: inout DoubleTapDetector, _ flags: TapModifiers = .control, down: Double, hold: Double = 0.08) -> Bool {
        _ = d.flagsChanged(flags, at: down)
        return d.flagsChanged([], at: down + hold)
    }

    @Test func twoQuickTapsFireOnTheSecondRelease() {
        var d = make()
        #expect(!tap(&d, down: 0))
        #expect(tap(&d, down: 0.2))
    }

    @Test func slowTapsDoNotFire() {
        var d = make()
        #expect(!tap(&d, down: 0))
        #expect(!tap(&d, down: 1.0))
    }

    @Test func controlUsedWithAKeyBetweenTapsDoesNotFire() {
        var d = make()
        #expect(!tap(&d, down: 0))
        d.otherInput()
        #expect(!tap(&d, down: 0.2))
    }

    @Test func anotherModifierMixedInDoesNotFire() {
        var d = make()
        #expect(!tap(&d, down: 0))
        _ = d.flagsChanged([.control, .shift], at: 0.2)
        let r028 = d.flagsChanged([], at: 0.28)
        #expect(!r028)
        #expect(!tap(&d, down: 0.35))
    }

}

@Suite("Quick shortcut")
struct QuickShortcutTests {

    @Test func oldDefaultAndRemovedPresetsMoveOnce() {
        for old in ["opt-space", "ctrl-shift-k", "ctrl-opt-space", "ctrl-opt-cmd-space", "ctrl-opt-cmd-s", "opt-cmd-m"] {
            #expect(HotKeyPreference.resolve(stored: old, alreadyMigrated: false) == "double-ctrl")
        }
    }

    @Test func doubleTapFallsBackUntilInputMonitoringIsGranted() {
        #expect(QuickShortcut.effectiveID(chosen: "double-ctrl", inputMonitoringGranted: false) == "ctrl-shift-space")
        #expect(QuickShortcut.effectiveID(chosen: "double-opt", inputMonitoringGranted: false) == "ctrl-shift-space")
        #expect(QuickShortcut.effectiveID(chosen: "double-ctrl", inputMonitoringGranted: true) == "double-ctrl")
        #expect(QuickShortcut.effectiveID(chosen: "opt-space", inputMonitoringGranted: false) == "opt-space")
        #expect(QuickShortcut.effectiveID(chosen: nil, inputMonitoringGranted: false) == nil)
    }
}
