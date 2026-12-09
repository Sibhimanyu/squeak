import Foundation
import Testing
@testable import SqueakMacCore

@Suite("Setup checklist")
struct SetupChecklistTests {
    private let installed = HooksStatus(state: .installed, message: "Hooks are installed.")
    private let connected = HostLinkReading(state: .connected)

    private func ready(_ tweak: (inout SetupFacts) -> Void = { _ in }) -> SetupFacts {
        var f = SetupFacts(service: .running, hooks: installed, linkAvailable: true, link: connected, notifications: .authorized, inputMonitoringOK: true, channelsConfigured: true)
        tweak(&f)
        return f
    }

    @Test func freshMacHasTheServiceFirstAndOthersBlocked() {
        let c = SetupChecklist(SetupFacts(service: .notInstalled, linkAvailable: true, hostInstalled: true))
        #expect(c.step(.service).state == .todo && c.step(.service).action == .installService)
        #expect(c.step(.hooks).state == .blocked && c.step(.hostLink).state == .blocked)
        #expect(c.primary == .service && !c.isComplete)
    }

    @Test func serviceStates() {
        #expect(SetupChecklist(ready()).step(.service).state == .done)
        #expect(SetupChecklist(SetupFacts(service: .failed("port busy"))).step(.service).state == .error)
        #expect(SetupChecklist(SetupFacts(service: .failed("port busy"))).step(.service).why == "port busy")
        #expect(SetupChecklist(SetupFacts(service: .failed("x"))).step(.service).action == .repairService)
        #expect(SetupChecklist(SetupFacts(service: .installing)).step(.service).action == nil)
        #expect(SetupChecklist(SetupFacts(service: .unavailable)).step(.service).state == .error)
    }

    @Test func hooksTransitions() {
        func hooks(_ tweak: (inout SetupFacts) -> Void) -> SetupStep { SetupChecklist(ready(tweak)).step(.hooks) }
        // Hooks only serve external Claude Code and Codex: never required, never a todo.
        #expect(hooks { $0.hooks = nil }.state == .optional)
        #expect(hooks { $0.hooks = nil }.action == nil)
        #expect(hooks { $0.hooks = HooksStatus(state: .missing) }.state == .optional)
        #expect(hooks { $0.hooks = HooksStatus(state: .missing) }.action == .installHooks)
        #expect(hooks { $0.hooks = HooksStatus(state: .partial) }.actionTitle == "Finish installing")
        #expect(hooks { $0.hooks = HooksStatus(state: .error, message: "settings.json is unreadable") }.state == .error)
        #expect(hooks { $0.hooks = HooksStatus(state: .error, message: "settings.json is unreadable") }.why == "settings.json is unreadable")
        #expect(hooks { $0.hooks = HooksStatus(state: .unknown) }.state == .error)
        #expect(hooks { $0.hooks = nil; $0.hooksProblem = "Couldn't write" }.state == .error)
        #expect(hooks { _ in }.state == .done)
        #expect(hooks { $0.service = .installing }.state == .blocked)
    }

    @Test func primaryIsTheFirstUnfinishedRequiredStep() {
        #expect(SetupChecklist(ready { $0.hooks = nil }).primary == nil)
        #expect(SetupChecklist(ready { $0.hooks = nil; $0.link = HostLinkReading(state: .pending) }).primary == .hostLink)
        #expect(SetupChecklist(ready { $0.link = HostLinkReading(state: .pending) }).primary == .hostLink)
        #expect(SetupChecklist(ready { $0.service = .failed("x") }).primary == .service)
    }

    @Test func optionalStepsNeverBlockComplete() {
        let c = SetupChecklist(ready { $0.notifications = .denied; $0.inputMonitoringOK = false; $0.channelsConfigured = false })
        #expect(c.isComplete && c.primary == nil && c.requiredRemaining == 0)
        #expect(SetupChecklist(ready { $0.link = HostLinkReading(state: .pending); $0.hostSkipped = true }).isComplete)
        #expect(SetupChecklist(ready { $0.hostInstalled = false; $0.link = nil }).isComplete)
        #expect(SetupChecklist(ready { $0.hooks = nil }).isComplete)
    }

}
