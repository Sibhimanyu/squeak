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

    /// A row with no `start` (or a garbled one) has no start control at all: the Mac never invents one from `canStartHere`.
    @Test func aRowWithNoStartDrawsNoControl() throws {
        for pond in [PondSummary(id: "p", name: "A", canStartHere: true), PondSummary(id: "p", name: "A", role: .member, canStartHere: false), PondSummary(id: "p", name: "A")] {
            #expect(pond.start == nil)
            #expect(PondChrome(access: .owner, ownerName: "Sibhi", pond: pond, detail: nil).start == .hidden)
            #expect(PondStartDoor.open(.init(pond: pond, projectId: "proj", name: "A", isPlainFolder: false, hasMain: true)).refusal != nil)
        }
        #expect(PondChrome(access: .owner).start == .hidden)
        let missing = try PondRowJSON.summary(#"{"id":"p","name":"A","canStartHere":true}"#)
        #expect(missing.start == nil)
        #expect(PondChrome(access: .owner, ownerName: nil, pond: missing, detail: nil).start == .hidden)
        // A garbled `start` reads as nothing, never a failed list.
        let bad = try PondRowJSON.summary(#"{"id":"p","name":"A","start":"yes"}"#)
        #expect(bad.start == nil)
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

    /// A refusal is kept for the control that was pressed until that Pond starts again; a page appearing does not clear it
    /// (nothing in the store clears itself), and it is not `PondsModel.note`.
    @Test func aRefusalIsKeptForTheControlAndNotClearedOnAppear() throws {
        var refusals = StartRefusals()
        let c = try #require(try Self.load().first { $0.pond.role == "viewer" })
        let opening = PondStartDoor.open(Self.subject(c, pond: try Self.summary(c)))
        let sentence = try #require(opening.refusal)
        refusals.record(sentence, for: "proj")
        // Any number of reads (the Dashboard appearing, redrawing) leaves it.
        for _ in 0..<3 { #expect(refusals.sentence(for: "proj") == sentence) }
        #expect(refusals.sentence(for: "other") == nil)
        refusals.clear("proj")
        #expect(refusals.sentence(for: "proj") == nil)
    }

    // MARK: Every entry point uses the one function

    private static func source(_ path: String) throws -> String {
        try String(contentsOf: repoRoot.appendingPathComponent("macos/Sources/SqueakMac").appendingPathComponent(path), encoding: .utf8)
    }

    /// Each control that starts a Duck in a Pond calls `openStart(pondKey:)`; none still reaches for the old doors.
    @Test func everyEntryPointCallsTheOneFunction() throws {
        let entries = [
            "Ponds/PondDashboard.swift",     // the Dashboard's start button
            "WorkbenchSidebar.swift",        // sidebar "+", New duck, the Main row, the Pond's "+"
            "Ponds/PondWorkspaces.swift",    // the Pond page's own-folder "New duck"
            "WorkbenchCentre.swift",         // the centre's "+"
            "AppModel.swift",                // Back and Forward replay
            "NewChatController.swift",       // ⌘N, the palette, a Pond named by a page, the Pond "+" of a plain folder
        ]
        for file in entries { #expect(try Self.source(file).contains("openStart("), Comment(rawValue: file)) }
        let dir = Self.repoRoot.appendingPathComponent("macos/Sources/SqueakMac")
        let files = try #require(FileManager.default.enumerator(at: dir, includingPropertiesForKeys: nil))
        let banned = ["PondThreadEntry", "PondStartThread", "openNewMainThread", "PondHomeView.startThread", "static func startThread(key"]
        var hits: [String] = []
        for case let url as URL in files where url.pathExtension == "swift" {
            let text = try String(contentsOf: url, encoding: .utf8)
            for token in banned where text.contains(token) { hits.append("\(url.lastPathComponent): \(token)") }
            // The one place that picks a Pond for ⌘N is the controller; no view redirects through it.
            if url.lastPathComponent != "NewChatController.swift", text.contains("NewThreadTarget.resolve(") { hits.append("\(url.lastPathComponent): NewThreadTarget.resolve") }
        }
        #expect(hits.isEmpty, "old start doors still in use: \(hits)")
    }

    /// The front door says no next to the control; it never writes `ponds.note` or `native.note`.
    @Test func theFrontDoorNeverUsesTheNotes() throws {
        let controller = try Self.source("NewChatController.swift")
        let start = try #require(controller.range(of: "func openStart("))
        let body = String(controller[start.lowerBound...].prefix(upTo: try #require(controller[start.lowerBound...].range(of: "\n    }\n")).lowerBound))
        #expect(!body.contains(".note"), "openStart must not write a note: \(body)")
        let dashboard = try Self.source("Ponds/PondDashboard.swift")
        #expect(dashboard.contains("startRefusal(key: key)") && dashboard.contains("from: .dashboard"))
    }
}
