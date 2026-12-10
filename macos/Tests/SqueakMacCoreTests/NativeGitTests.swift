import Foundation
import Testing
@testable import SqueakMacCore

private func pr(
    _ state: NativePullRequest.State = .open, draft: Bool = false, mergeable: Bool? = true, checks: NativePullRequest.Checks = .passing
) -> NativePullRequest {
    NativePullRequest(number: 7, url: "https://github.com/o/r/pull/7", state: state, draft: draft, mergeable: mergeable, checks: checks)
}

private func status(_ pr: NativePullRequest? = nil, dirty: Int = 0, ahead: Int? = 1, behind: Int? = 0, reason: String? = "none") -> NativeGitStatus {
    NativeGitStatus(branch: "me/duck", base: "master", ahead: ahead, behind: behind, dirty: dirty, pr: pr, prReason: reason)
}

struct GitPrimaryTests {
    @Test func noPullRequestOffersCreateOnlyWithSomethingToPutInOne() {
        #expect(GitPresentation.primary(status()) == .action(.createPR))
        #expect(GitPresentation.primary(status(dirty: 2, ahead: 0)) == .action(.createPR))
        #expect(GitPresentation.primary(status(ahead: 0)) == nil)
        // gh missing or GitHub unreachable: nothing to press, the note says why.
        #expect(GitPresentation.primary(status(reason: "gh-missing")) == nil)
        #expect(GitPresentation.primary(status(reason: "unavailable")) == nil)
    }

    @Test func anOpenPullRequestFollowsConflictsThenChecksThenWorkThenMerge() {
        #expect(GitPresentation.primary(status(pr(mergeable: false, checks: .failing))) == .action(.resolveConflicts))
        #expect(GitPresentation.primary(status(pr(checks: .failing))) == .action(.fixErrors))
        #expect(GitPresentation.primary(status(pr(), dirty: 1)) == .action(.commitPush))
        #expect(GitPresentation.primary(status(pr())) == .action(.merge))
        #expect(GitPresentation.primary(status(pr(checks: .none))) == .action(.merge))
    }

    @Test func nothingToPressWhileGitHubOrTheChecksAreStillWorking() {
        #expect(GitPresentation.primary(status(pr(checks: .running))) == nil)
        #expect(GitPresentation.primary(status(pr(mergeable: nil))) == nil)
        #expect(GitPresentation.primary(status(pr(draft: true))) == nil)
    }

    @Test func mergedAndClosedAreQuietWords() {
        #expect(GitPresentation.primary(status(pr(.merged))) == .merged)
        #expect(GitPresentation.primary(status(pr(.closed))) == .closed)
    }

}

struct GitWordsTests {

    @Test func onlyHttpsPullRequestLinksOpen() {
        #expect(GitPresentation.prURL(status(pr())) != nil)
        #expect(GitPresentation.prURL(status(NativePullRequest(number: 1, url: "file:///etc/passwd"))) == nil)
        #expect(GitPresentation.prURL(status()) == nil)
    }

}

struct WorkspaceLifecycleTests {

    @Test func onlyAnUncommittedRefusalCanBeForced() {
        #expect(WorkspaceLifecycle.refusal(NativeHostError.http(409, "The workspace has uncommitted changes.")) == .uncommitted)
        #expect(WorkspaceLifecycle.refusal(NativeHostError.http(409, "A chat in this workspace is still working or waiting. Stop it first."))
            == .other("A chat in this workspace is still working or waiting. Stop it first."))
        #expect(WorkspaceLifecycle.refusal(NativeHostError.hostDown) == .other("Squeak's session host isn't running"))
    }
}

struct ProjectSettingsDraftTests {
    private static let json = #"""
    {"settings":{"setupScript":"npm i","runScript":null,"archiveScript":null,"branchPrefix":null,"mergeMethod":null,"prompts":{"review":"Look hard."}},
     "effective":{"setupScript":"npm i","runScript":"npm run dev","archiveScript":null,"branchPrefix":"me/","mergeMethod":"squash","prompts":{}},
     "sources":{"setupScript":"project","runScript":"conductor.json","archiveScript":"default","branchPrefix":"default","mergeMethod":"default","prompts":{"review":"project"}},
     "defaultPrompts":{"create-pr":"Open a PR against {base}.","review":"Review it."}}
    """#

    @Test func decodesWhatTheHostReports() throws {
        let s = try JSONDecoder().decode(NativeProjectSettings.self, from: Data(Self.json.utf8))
        #expect(s.settings.setupScript == "npm i" && s.settings.runScript == nil)
        #expect(s.effective.runScript == "npm run dev" && s.sources.runScript == "conductor.json")
        #expect(s.sources.prompts["review"] == "project" && s.defaultPrompts["create-pr"] == "Open a PR against {base}.")
    }

    @Test func onlyChangesGoAndEmptyFieldsClear() throws {
        let s = try JSONDecoder().decode(NativeProjectSettings.self, from: Data(Self.json.utf8))
        var d = ProjectSettingsDraft(s)
        d.setupScript = "  "
        d.runScript = "pnpm dev"
        d.mergeMethod = "rebase"
        d.branchPrefix = "feat"
        d.prompts["create-pr"] = "Open a draft PR."
        d.prompts["review"] = "Review it."   // equals the default: clears the override
        let p = d.patch(from: s)
        #expect(p["setupScript"] == .null && p["runScript"] == .string("pnpm dev"))
        #expect(p["mergeMethod"] == .string("rebase") && p["branchPrefix"] == .string("feat"))
        #expect(p["archiveScript"] == nil)
        #expect(p["prompts"] == .object(["create-pr": .string("Open a draft PR."), "review": .null]))
    }
}

private final class Stub: HTTPTransport, @unchecked Sendable {
    private let lock = NSLock()
    private var log: [HTTPRequest] = []
    let handler: @Sendable (HTTPRequest) -> HTTPResponse
    init(_ handler: @escaping @Sendable (HTTPRequest) -> HTTPResponse) { self.handler = handler }
    var requests: [HTTPRequest] { lock.withLock { log } }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse {
        lock.withLock { log.append(request) }
        return handler(request)
    }
}

struct NativeGitClientTests {
    private func client(_ stub: Stub) -> NativeHostClient {
        NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: stub, tokenProvider: { "tok" })
    }

    @Test func aRefusalCarriesTheHostsSentence() async {
        let stub = Stub { _ in HTTPResponse(status: 409, body: Data(#"{"error":"The checks are failing. Fix them before merging."}"#.utf8)) }
        do {
            _ = try await client(stub).merge(sessionId: "s1")
            Issue.record("expected a refusal")
        } catch let e as NativeHostError {
            #expect(e == .http(409, "The checks are failing. Fix them before merging."))
        } catch { Issue.record("wrong error") }
    }

}
