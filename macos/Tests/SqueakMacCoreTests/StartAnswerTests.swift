import Foundation
import Testing
@testable import SqueakMacCore

/// Spec 22 (docs/specs/22-start-a-duck.md): one fixture of Pond kinds with the expected start answer, shared with the
/// daemon's tests (`src/native/fixtures/start-answers.json`, read by `src/flotilla/mount.test.ts` and
/// `shared-diff-start.test.ts`). These check the Mac's entry points against it: `PondThreadEntry.resolve` (what the Pond
/// dashboard's "Start a duck" opens, through `PondStartThread.offer`) and `NewThreadTarget.resolve` (the sidebar "+",
/// New duck and the new-duck shortcut). Cases that are wrong today sit inside `withKnownIssue`; slice 22.5 flips them.
///
/// `PondDashboard.startThread` and the page itself live in the app target (`macos/Sources/SqueakMac`), which is not
/// testable from here; this covers what Core exposes of them.
@Suite struct StartAnswerTests {
    struct Fixture: Decodable {
        struct Pond: Decodable {
            var kind: String
            var remote: Bool
            var shared: Bool
            var role: String
            var heldHere: Bool
            var startDucks: String?
        }
        struct Refusal: Decodable, Equatable { var reason: String; var sentence: String }
        struct Answer: Decodable {
            var may: Bool
            var runsOn: String?
            var `where`: String?
            var refusal: Refusal?
        }
        struct Case: Decodable {
            var name: String
            var pond: Pond
            var answer: Answer
        }
        var cases: [Case]
    }

    static func load() throws -> [Fixture.Case] {
        // The repo root is four levels above this file: SqueakMacCoreTests, Tests, macos, the repo.
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        let url = root.appendingPathComponent("src/native/fixtures/start-answers.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url)).cases
    }

    /// The Pond as the daemon's list sends it for this kind. `canStartHere` is the daemon's word: true on the Owner's own
    /// Mac when it holds the project, false for a Member (a Member's Duck runs on the Owner's Mac); nil is a host that sent none.
    static func summary(_ c: Fixture.Case, canStartHere: Bool?) -> PondSummary {
        let role = PondRole(rawValue: c.pond.role) ?? .viewer
        return PondSummary(
            id: "p", name: "StuTalk", role: role, memberCount: c.pond.shared ? 2 : 1,
            gitRemote: c.pond.remote ? "git@github.com:a/b.git" : nil,
            projectId: c.pond.heldHere ? "proj" : nil, local: !c.pond.shared, canStartHere: canStartHere, ownerName: "Sibhi")
    }

    /// What the Mac answers today, in the fixture's words.
    static func macAnswer(_ c: Fixture.Case, canStartHere: Bool?) -> (may: Bool, runsOn: String?, sentence: String?) {
        let pond = summary(c, canStartHere: canStartHere)
        switch PondThreadEntry.resolve(pond: pond, workspaces: [], projectKind: c.pond.kind, hasMain: c.pond.kind == "git") {
        case .open(_, let context): return (true, context.runsOnOwner ? "owner" : "here", nil)
        case .refuse(let why): return (false, nil, why)
        }
    }

    static func hostSays(_ c: Fixture.Case) -> Bool? {
        c.pond.role == "owner" && c.pond.heldHere ? true : false
    }

    /// Whether the Mac's answer equals the fixture's.
    static func agrees(_ c: Fixture.Case, canStartHere: Bool?) -> Bool {
        let got = macAnswer(c, canStartHere: canStartHere)
        guard got.may == c.answer.may, got.runsOn == c.answer.runsOn else { return false }
        return c.answer.refusal.map { $0.sentence == got.sentence } ?? true
    }

    @Test func theFixtureHasEveryPondKind() throws {
        let cases = try Self.load()
        #expect(cases.count >= 9)
        #expect(cases.contains { $0.pond.kind == "folder" && !$0.pond.shared && $0.pond.role == "owner" && $0.answer.may })
        #expect(cases.allSatisfy { $0.answer.where == "pond" || !$0.answer.may })
        let viewers = Set(cases.filter { $0.pond.role == "viewer" }.compactMap { $0.answer.refusal?.sentence })
        #expect(viewers == ["Viewers can\u{2019}t start Ducks."])
    }

    /// The Mac with the daemon's answer in hand: the Owner's Pond opens the page, a Member's runs on the Owner's Mac, a
    /// Viewer is refused with the one sentence. Wrong today: the Viewer sentence's case, and the Room-first Member refusal: the Mac asks `PondCan(role:)`
    /// (a Member may), not the Pond policy, so it opens a page the daemon will refuse. Flips in 22.5.
    @Test func dashboardStartMatchesTheFixtureWhenTheDaemonAnswers() throws {
        for c in try Self.load() {
            let host = Self.hostSays(c)
            if c.name.contains("Room first") || c.pond.role == "viewer" {
                // Room first: the Mac ignores the Pond policy. Viewer: the Mac says "ducks", the shared sentence says "Ducks".
                withKnownIssue("Wrong today (spec 22): the Mac decides on its own; 22.5 flips this.") {
                    #expect(Self.agrees(c, canStartHere: host), Comment(rawValue: c.name))
                }
            } else {
                #expect(Self.agrees(c, canStartHere: host), Comment(rawValue: c.name))
            }
        }
    }

    /// Bug A, the dead button: with no `canStartHere` in the Pond (an older host, a list that has not caught up), the Owner's
    /// Pond with no Git remote falls to "needs a Git remote" and the refusal never shows. StuTalk is exactly that. The Pond
    /// with a remote opens. Flips in 22.5, when the Mac stops deciding and opens what the daemon says.
    @Test func dashboardStartForAPondWithNoRemoteDoesNotRefuseTheOwner() throws {
        let cases = try Self.load().filter { $0.pond.role == "owner" }
        for c in cases {
            if c.pond.remote {
                #expect(Self.agrees(c, canStartHere: nil), Comment(rawValue: c.name))
            } else {
                withKnownIssue("Wrong today (spec 22): \"needs a Git remote\" is false for an Owner's Pond; 22.5 flips this.") {
                    #expect(Self.agrees(c, canStartHere: nil), Comment(rawValue: c.name))
                }
            }
        }
    }

    /// The StuTalk case by name, at the button's own decision (`PondStartThread.offer`): the Owner's empty local folder
    /// is offered a start, and never "needs a Git remote". With the daemon's `canStartHere: true` that holds today.
    @Test func stuTalkIsOfferedAStartWhenTheDaemonSaysSo() throws {
        let c = try #require(try Self.load().first { $0.name.contains("StuTalk") })
        #expect(PondStartThread.offer(for: Self.summary(c, canStartHere: true)) == .start)
        withKnownIssue("Wrong today (spec 22): the offer falls back to the Git-remote rule; 22.5 flips this.") {
            #expect(PondStartThread.offer(for: Self.summary(c, canStartHere: nil)) == .start)
        }
    }

    /// The sidebar "+", New duck and the new-duck shortcut for a Pond in a plain folder with no stream yet: the New duck page
    /// for that Pond (ADR 0003: a folder Pond starts in its folder; a Stream is never required), not a redirect. Git Ponds
    /// open already. Flips in 22.5.
    @Test func newDuckForAFolderPondOpensThatPondsPage() throws {
        for c in try Self.load() where c.pond.role == "owner" {
            let pond = NewThreadTarget.Pond(id: "proj", isPlainFolder: c.pond.kind == "folder")
            let want = NewPage.thread(projectId: "proj", workspaceId: nil)
            let check = {
                #expect(NewThreadTarget.resolve(want, ponds: [pond], workspaceProjectIds: []) == want, Comment(rawValue: c.name))
            }
            if c.pond.kind == "folder" {
                withKnownIssue("Wrong today (spec 22): \"a plain folder starts only in a stream that exists\"; 22.5 flips this.", check)
            } else {
                check()
            }
        }
    }
}
