import Foundation
import Testing

@testable import SqueakMacCore

private let root = "/Users/x/Library/Application Support/squeak/daemon"
private let managed = ["\(root)/current/node", "\(root)/current/dist/squeak/cli.js", "start"]

private func facts(plist: [String]? = managed, installed: String?, bundled: String?, failed: String? = nil) -> DaemonFacts {
    DaemonFacts(plistArguments: plist, installedVersion: installed, bundledVersion: bundled, failedVersion: failed, supportDaemonRoot: root)
}

@Suite struct EngineUpdateStateTests {
    @Test func olderInstalledThanBundledIsFinishing() {
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.1+bbb")) == .finishing)
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.0+bbb")) == .finishing)
    }

    @Test func equalIsCurrent() {
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.0+aaa")) == .current)
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.1+aaa", bundled: "2.0.0+aaa")) == .current)
    }

    @Test func aRolledBackUpdateIsNotFinishing() {
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.1+bbb", failed: "2.0.1+bbb")) == .current)
        // A marker for some other version does not hide a real update.
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.1+bbb", failed: "1.9.0+zzz")) == .finishing)
    }

    @Test func missingVersionsAreCurrent() {
        #expect(EngineUpdateState.of(facts: facts(installed: nil, bundled: "2.0.1+bbb")) == .current)
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: nil)) == .current)
        #expect(EngineUpdateState.of(facts: facts(installed: nil, bundled: nil)) == .current)
    }

    @Test func aCheckoutIsNeverFinishing() {
        let checkout = ["/usr/local/bin/node", "/Users/x/conductor/repos/squeak/dist/squeak/cli.js", "start"]
        #expect(EngineUpdateState.of(facts: facts(plist: checkout, installed: "2.0.0+aaa", bundled: "2.0.1+bbb")) == .current)
    }

    @Test func aHeldBackHostRestartIsFinishing() {
        let same = facts(installed: "2.0.1+bbb", bundled: "2.0.1+bbb")
        #expect(EngineUpdateState.of(facts: same, hostRestartPending: true) == .finishing)
        #expect(EngineUpdateState.of(facts: same, hostRestartPending: false) == .current)
        // ...unless that build was rolled back.
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.1+bbb", bundled: "2.0.1+bbb", failed: "2.0.1+bbb"), hostRestartPending: true) == .current)
    }

    @Test func decodeErrorWhileFinishingSaysTheCalmSentence() {
        #expect(EngineUpdateState.calmLine(for: NativeHostError.badResponse, state: .finishing) == "Squeak\u{2019}s engine is finishing an update.")
    }

    @Test func otherwiseTodaysErrorStays() {
        #expect(EngineUpdateState.calmLine(for: NativeHostError.badResponse, state: .current) == nil)
        #expect(EngineUpdateState.calmLine(for: NativeHostError.http(500, "x"), state: .finishing) == nil)
        #expect(EngineUpdateState.calmLine(for: URLError(.cannotConnectToHost), state: .finishing) == nil)
    }

    @Test func aPondReadThatFailedWhileFinishingShowsTheCalmLine() {
        let f = PondFreshness.of(detail: nil, pond: nil, reading: false, failed: true, engineUpdating: true)
        #expect(f == .engineUpdating && f.line == EngineUpdateState.line && !f.isProblem && f.canWrite)
        #expect(PondFreshness.of(detail: nil, pond: nil, reading: false, failed: true, engineUpdating: false) == .couldntRead)
        #expect(PondFreshness.of(detail: nil, pond: nil, reading: false, failed: false, engineUpdating: true) == .live)
    }
}
