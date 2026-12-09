import Foundation
import Testing

@testable import SqueakMacCore

@Suite struct PondWorkScopeTests {
    private let scope = PondWorkScope(key: "greenroom", projectId: "p-1", name: "Greenroom", root: "/Users/me/greenroom")

    private func session(_ id: String, cwd: String?, at: TimeInterval) -> HostSession {
        HostSession(key: SessionKey(provider: "squeak", hostSessionId: id), cwd: cwd, lastActivityAt: Date(timeIntervalSince1970: at))
    }

    @Test func paneIsKeyedByProjectIdNotName() {
        #expect(scope.paneKey == "pond:p-1")
        var renamed = scope
        renamed.name = "Other"
        #expect(renamed.paneKey == scope.paneKey)
        #expect(scope.paneKey != WorkPaneMetrics.duckKey(duckId: "p-1", sessionKey: "x"))
    }

    @Test func changesComeFromARealSessionInThePondFolderOnly() {
        let main = session("main", cwd: "/Users/me/greenroom/", at: 5)
        let newer = session("newer", cwd: "/Users/me/greenroom", at: 9)
        let branch = session("branch", cwd: "/Users/me/greenroom-wt/sage", at: 99)
        #expect(scope.changesSession(in: [main, branch, newer])?.key.hostSessionId == "newer")
        #expect(scope.changesSession(in: [branch]) == nil)
        #expect(scope.changesSession(in: []) == nil)
    }

    @Test func openRequestsForOtherFoldersAreNotThePondsOwn() {
        #expect(scope.owns(root: nil))
        #expect(scope.owns(root: "/Users/me/greenroom/"))
        #expect(!scope.owns(root: "/Users/me/elsewhere"))
    }

}

@Suite struct PondPageChromeTests {

}
