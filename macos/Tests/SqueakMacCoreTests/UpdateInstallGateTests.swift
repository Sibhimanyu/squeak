import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct UpdateInstallGateTests {
    @Test func nothingToLoseInstalls() {
        #expect(UpdateInstallGate.onPress(busyTerminals: 0) == .installNow)
    }
    @Test func busyTerminalsAsk() {
        #expect(UpdateInstallGate.onPress(busyTerminals: 2) == .ask(busyTerminals: 2))
        #expect(UpdateInstallGate.question(busyTerminals: 2) == "2 terminal tabs are running commands. Installing closes them.")
        #expect(UpdateInstallGate.question(busyTerminals: 1).contains("1 terminal tab is running a command"))
    }
}

@Suite struct EngineCatchUpTests {
    @Test func waitsWhileBusyRestartsWhenFree() {
        let busy = HostProbe.sessions(statuses: ["working", "idle", "awaiting_answer"])
        #expect(EngineCatchUp.decide(pending: true, probe: busy) == .wait(chats: 2))
        #expect(EngineCatchUp.decide(pending: true, probe: .sessions(statuses: ["idle"])) == .restart)
        #expect(EngineCatchUp.decide(pending: true, probe: .down) == .restart)
        #expect(EngineCatchUp.decide(pending: false, probe: .down) == .none)
        #expect(EngineCatchUp.decide(pending: true, probe: .unreadable) == .wait(chats: nil))
    }
    @Test func restartNowIgnoresBusy() {
        #expect(EngineCatchUp.decide(pending: true, probe: .sessions(statuses: ["working"]), force: true) == .restart)
    }
    @Test func pendingSurvivesRelaunch() {
        let suite = "engine-catchup-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: suite)!
        defer { d.removePersistentDomain(forName: suite) }
        #expect(EngineCatchUpStore(defaults: d).pending == false)
        EngineCatchUpStore(defaults: d).pending = true
        #expect(EngineCatchUpStore(defaults: d).pending)
    }
}

@Suite struct QuickDraftPersistenceTests {
}

@Suite struct DraftFlushTests {
    @Test func slowWriteDoesNotHangTheQuit() {
        let start = Date()
        let finished = DraftFlush.waitFor(timeout: 0.2) { try? await Task.sleep(for: .seconds(3)) }
        #expect(!finished)
        #expect(Date().timeIntervalSince(start) < 1.5)
    }
}
