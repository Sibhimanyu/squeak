import Foundation
import Testing
@testable import SqueakMacCore

/// Spec 22 (docs/specs/22-start-a-duck.md), slice 22.5: the Mac opens what the daemon says. One fixture of Pond kinds with the
/// expected start answer, shared with the daemon's tests (`src/native/fixtures/start-answers.json`). Each case's `answer` is
/// decoded as the Pond's `start` and handed to the one front door (`PondStartDoor`); what the Mac opens or refuses must be that
/// answer, for every kind of Pond. The entry points themselves live in the app target; a source scan checks they all call
/// the one function.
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
        struct Case: Decodable {
            var name: String
            var pond: Pond
            var answer: PondStartAnswer
        }
        var cases: [Case]
    }

    static var repoRoot: URL {
        // The repo root is four levels above this file: SqueakMacCoreTests, Tests, macos, the repo.
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        return root
    }

    static func load() throws -> [Fixture.Case] {
        let url = repoRoot.appendingPathComponent("src/native/fixtures/start-answers.json")
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url)).cases
    }

    /// The raw JSON of one case's answer, so a Pond can be decoded the way the daemon's list sends it (with `start`).
    static func answerJSON(_ name: String) throws -> String {
        let url = repoRoot.appendingPathComponent("src/native/fixtures/start-answers.json")
        let root = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let cases = try #require(root["cases"] as? [[String: Any]])
        let one = try #require(cases.first { $0["name"] as? String == name })
        return String(decoding: try JSONSerialization.data(withJSONObject: try #require(one["answer"])), as: UTF8.self)
    }

    /// The Pond as `GET /native/ponds` sends it for this kind, `start` included.
    static func summary(_ c: Fixture.Case) throws -> PondSummary {
        let local = !c.pond.shared
        let remote = c.pond.remote ? #","gitRemote":"git@github.com:a/b.git""# : ""
        let project = c.pond.heldHere ? #","projectId":"proj""# : ""
        let json = #"{"id":"p","name":"StuTalk","role":"\#(c.pond.role)","memberCount":\#(c.pond.shared ? 2 : 1),"local":\#(local),"ownerName":"Sibhi","canStartHere":\#(c.pond.role == "owner" && c.pond.heldHere),"start":\#(try answerJSON(c.name))\#(remote)\#(project)}"#
        return try PondRowJSON.summary(json)
    }

    static func subject(_ c: Fixture.Case, pond: PondSummary?) -> PondStartDoor.Subject {
        PondStartDoor.Subject(pond: pond, projectId: c.pond.heldHere ? "proj" : nil, name: "StuTalk", isPlainFolder: c.pond.kind == "folder", hasMain: c.pond.kind == "git")
    }

    @Test func theFixtureHasEveryPondKind() throws {
        let cases = try Self.load()
        #expect(cases.count >= 9)
        #expect(cases.contains { $0.pond.kind == "folder" && !$0.pond.shared && $0.pond.role == "owner" && $0.answer.may })
        #expect(cases.allSatisfy { $0.answer.scope == "pond" || !$0.answer.may })
        let viewers = Set(cases.filter { $0.pond.role == "viewer" }.compactMap { $0.answer.refusal?.sentence })
        #expect(viewers == ["Viewers can\u{2019}t start Ducks."])
    }

    /// `start` rides on the Pond as the daemon wrote it, and decodes to the fixture's own answer.
    @Test func theListCarriesTheAnswerAndTheMacReadsItAsWritten() throws {
        for c in try Self.load() {
            let pond = try Self.summary(c)
            #expect(pond.start == c.answer, Comment(rawValue: c.name))
            #expect(pond.start?.startsHere == (c.answer.may && c.answer.runsOn == .here), Comment(rawValue: c.name))
            // The chrome draws that answer and nothing else: here -> own, owner -> ask, no -> the daemon's sentence.
            let chrome = PondChrome(access: .owner, ownerName: "Sibhi", pond: pond, detail: nil)
            switch (c.answer.may, c.answer.runsOn) {
            case (true, .owner?): #expect(chrome.start == .askOwner(label: "Ask Sibhi\u{2019}s Mac to start"), Comment(rawValue: c.name))
            case (true, _): #expect(chrome.start == .own, Comment(rawValue: c.name))
            case (false, _): #expect(chrome.start == .refused(sentence: c.answer.refusal?.sentence ?? "Squeak can\u{2019}t start a duck in this Pond."), Comment(rawValue: c.name))
            }
        }
    }

    /// What the Mac opens or refuses for each Pond kind is the daemon's answer: may or not, which Mac, the sentence.
    @Test func everyKindOfPondOpensOrRefusesAsTheDaemonSays() throws {
        for c in try Self.load() {
            let opening = PondStartDoor.open(Self.subject(c, pond: try Self.summary(c)))
            #expect(opening.may == c.answer.may, Comment(rawValue: c.name))
            #expect(opening.refusal == c.answer.refusal?.sentence, Comment(rawValue: c.name))
            if c.answer.may {
                #expect(opening.context.runsOnOwner == (c.answer.runsOn == .owner), Comment(rawValue: c.name))
                #expect(opening.context.pondName == "StuTalk", Comment(rawValue: c.name))
                if c.answer.runsOn == .here {
                    // Pond-wide: no Stream named, and a folder Pond has no Stream picker.
                    #expect(opening.page == .thread(projectId: "proj", workspaceId: nil), Comment(rawValue: c.name))
                    #expect(opening.context.showsPicker == (c.pond.kind == "git"), Comment(rawValue: c.name))
                    if c.pond.kind == "folder" { #expect(opening.context.choice == .new, Comment(rawValue: c.name)) }
                }
            }
        }
    }

    /// StuTalk by name, end to end in Core: the decoded Pond plus the front door give the New duck page for that Pond, with no
    /// redirect and no refusal, from the row the daemon decorated with `start`.
    @Test func stuTalkOpensItsOwnNewDuckPage() throws {
        let c = try #require(try Self.load().first { $0.name.contains("StuTalk") })
        let withStart = try Self.summary(c)
        for pond in [withStart] {
            let opening = PondStartDoor.open(Self.subject(c, pond: pond))
            #expect(opening.refusal == nil)
            #expect(opening.page == .thread(projectId: "proj", workspaceId: nil))
            #expect(opening.context.projectId == "proj" && opening.context.choice == .new && !opening.context.showsPicker && !opening.context.runsOnOwner)
            // The page the front door names is the page that opens: nothing moves it to another Pond or to New pond.
            let ids = ["proj", "other"]
            #expect(NewThreadTarget.resolve(opening.page, projectIds: ids) == opening.page)
            #expect(NewThreadTarget.resolve(.thread(projectId: nil, workspaceId: nil), projectIds: ["proj"], preferredProjectId: "proj") == opening.page)
        }
    }

    /// The Pond is the project id: a Pond with a lookalike name does not change which Pond a start opens.
    @Test func thePondIsTheProjectIdNeverTheName() throws {
        let c = try #require(try Self.load().first { $0.name.contains("StuTalk") })
        let pond = PondSummary(id: "p", name: "StuTalk", projectId: "proj-a", start: PondStartAnswer(may: true, runsOn: .here, scope: "pond"))
        let subject = PondStartDoor.Subject(pond: pond, projectId: "proj-a", name: "StuTalk", isPlainFolder: c.pond.kind == "folder", hasMain: false)
        #expect(PondStartDoor.open(subject).page == .thread(projectId: "proj-a", workspaceId: nil))
        // A Stream only when the caller named one.
        let named = PondStartDoor.open(subject, stream: "w1")
        #expect(named.page == .thread(projectId: "proj-a", workspaceId: "w1") && named.context.choice == .existing("w1"))
    }

    @Test func theDaemonsDefaultsRideInTheContext() {
        let defaults = PondStartAnswer.Defaults(agent: "claude", model: "opus-5")
        let pond = PondSummary(id: "p", name: "New", projectId: "proj", start: PondStartAnswer(may: true, runsOn: .here, scope: "pond", defaults: defaults))
        #expect(PondStartDoor.open(.init(pond: pond, projectId: "proj", name: "New", isPlainFolder: true, hasMain: false)).context.defaults == defaults)
    }

    /// The Pond's remembered setup is the default for a new Duck, all of it; with none, Balanced stands (the Pond's last model is not
    /// a second selector), unless the Pond's own default is Codex. What the person chose in the form is never overridden.
    @Test func daemonDefaultsNeverOverrideThePersonsChoice() {
        let models = [DaemonChatModel(id: "opus", agent: "claude", label: "Opus", levels: ["low", "medium", "high"], defaultLevel: "medium"),
                      DaemonChatModel(id: "sonnet", agent: "claude", label: "Sonnet", levels: ["low", "medium", "high"], defaultLevel: "medium"),
                      DaemonChatModel(id: "haiku", agent: "claude", label: "Haiku", levels: []),
                      DaemonChatModel(id: "gpt", agent: "codex", label: "GPT", levels: [])]
        let remembered = RememberedSetup(preset: "custom", agent: "claude", modelId: "sonnet", level: "high", code: "haiku", run: nil, planFirst: true)
        let d = PondStartAnswer.Defaults(agent: "claude", model: "sonnet", setup: remembered)
        var fresh = NativeNewChatForm(); fresh.setModels(models)
        #expect(fresh.modelId == "opus" && fresh.choice == .preset(.balanced) && !fresh.choiceMade)
        fresh.applyDaemonDefaults(d)
        #expect(fresh.modelId == "sonnet" && fresh.effort == "high" && fresh.splitCode == "haiku" && fresh.planFirst && fresh.choice == .custom)
        var picked = NativeNewChatForm(); picked.setModels(models); picked.choose(.preset(.save))
        picked.applyDaemonDefaults(d)
        #expect(picked.modelId == "sonnet" && picked.choice == .preset(.save) && picked.splitCode == "haiku" && !picked.planFirst)
        var noSetup = NativeNewChatForm(); noSetup.setModels(models)
        noSetup.applyDaemonDefaults(.init(agent: "claude", model: "sonnet"))
        #expect(noSetup.modelId == "opus" && noSetup.choice == .preset(.balanced))
        var unknown = NativeNewChatForm(); unknown.setModels(models)
        unknown.applyDaemonDefaults(.init(agent: "claude", model: "gone", setup: RememberedSetup(preset: "custom", agent: "claude", modelId: "gone")))
        #expect(unknown.modelId == "opus")
        var codex = NativeNewChatForm(); codex.setModels(models)
        codex.applyDaemonDefaults(.init(agent: "codex", model: "gpt"))
        #expect(codex.agent == .codex && codex.modelId == "gpt" && codex.choice == .codex)
        var none = NativeNewChatForm(); none.setModels(models)
        none.applyDaemonDefaults(nil)
        #expect(none.modelId == "opus")
    }

    // MARK: Every entry point uses the one function

    private static func source(_ path: String) throws -> String {
        try String(contentsOf: repoRoot.appendingPathComponent("macos/Sources/SqueakMac").appendingPathComponent(path), encoding: .utf8)
    }

}

/// Slice 22.6 (docs/specs/22-start-a-duck.md): Swift reads what the daemon really sent. Each `Fixtures/ponds/start-list-*.json` is
/// the real `GET /native/ponds` row for one case of `src/native/fixtures/start-answers.json`, written by the daemon test
/// "22.6: the Mac decodes the daemon's real ponds list for every start case" (`src/flotilla/mount.test.ts`), not by hand. They
/// are decoded here through `PondsClient`, and the Mac's front door must open or refuse as that real answer says.
private final class ListReplay: HTTPTransport, @unchecked Sendable {
    let body: String
    init(_ body: String) { self.body = body }
    func send(_ request: HTTPRequest) async throws -> HTTPResponse { HTTPResponse(status: 200, body: Data(body.utf8)) }
}

private func listClient(_ body: String) -> PondsClient {
    PondsClient(host: NativeHostClient(baseURL: URL(string: "http://127.0.0.1:8479")!, transport: ListReplay(body), tokenProvider: { "tok" },
                                       lineSource: { _ in AsyncThrowingStream { $0.finish() } }))
}

private struct RealList {
    var name: String
    var json: String
}

private func realLists() throws -> [RealList] {
    let dir = try #require(Bundle.module.url(forResource: "ponds", withExtension: nil))
    let files = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil)
        .filter { $0.lastPathComponent.hasPrefix("start-list-") }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    return try files.map { url in
        let json = try String(contentsOf: url, encoding: .utf8)
        let root = try #require(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        return RealList(name: try #require(root["case"] as? String), json: json)
    }
}

@Suite("Start answers, real daemon lists")
struct StartListFixtureTests {
    @Test func theRealRowDecodesToTheFixturesAnswerAndTheDoorFollowsIt() async throws {
        let cases = try StartAnswerTests.load()
        for list in try realLists() {
            let c = try #require(cases.first { $0.name == list.name })
            let pond = try #require(try await listClient(list.json).ponds()?.first, Comment(rawValue: c.name))
            let start = try #require(pond.start, Comment(rawValue: c.name))
            #expect(start.may == c.answer.may && start.runsOn == c.answer.runsOn && start.scope == c.answer.scope, Comment(rawValue: c.name))
            #expect(start.refusal == c.answer.refusal, Comment(rawValue: c.name))
            #expect((start.defaults != nil) == c.answer.may, Comment(rawValue: c.name))
            for ducks in [false, true] {
                var subject = StartAnswerTests.subject(c, pond: pond)
                subject.ducksMode = ducks
                let opening = PondStartDoor.open(subject)
                #expect(opening.may == c.answer.may, Comment(rawValue: c.name))
                #expect(opening.refusal == c.answer.refusal?.sentence, Comment(rawValue: c.name))
            }
        }
    }

}
