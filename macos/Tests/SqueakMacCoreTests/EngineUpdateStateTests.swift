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

    @Test func aRolledBackUpdateIsNotFinishing() {
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.1+bbb", failed: "2.0.1+bbb")) == .current)
        // A marker for some other version does not hide a real update.
        #expect(EngineUpdateState.of(facts: facts(installed: "2.0.0+aaa", bundled: "2.0.1+bbb", failed: "1.9.0+zzz")) == .finishing)
    }

    @Test func aCheckoutIsNeverFinishing() {
        let checkout = ["/usr/local/bin/node", "/Users/x/conductor/repos/squeak/dist/squeak/cli.js", "start"]
        #expect(EngineUpdateState.of(facts: facts(plist: checkout, installed: "2.0.0+aaa", bundled: "2.0.1+bbb")) == .current)
    }

    @Test func decodeErrorWhileFinishingSaysTheCalmSentence() {
        #expect(EngineUpdateState.calmLine(for: NativeHostError.badResponse, state: .finishing) == "Squeak\u{2019}s engine is finishing an update.")
    }

}
