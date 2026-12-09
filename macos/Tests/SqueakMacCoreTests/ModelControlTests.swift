import Foundation
import Testing
@testable import SqueakMacCore

// The one model control: the pill words, the rows, the Custom fields and the setup <-> choice mapping (`ModelControl`).

private let models: [DaemonChatModel] = [
    DaemonChatModel(id: "opus-5-5-1m", agent: "claude", label: "Opus 5.5 · 1M", levels: ["low", "medium", "high", "xhigh"], defaultLevel: "medium"),
    DaemonChatModel(id: "sonnet-5-5", agent: "claude", label: "Sonnet 5.5", levels: ["low", "medium", "high"], defaultLevel: "medium"),
    DaemonChatModel(id: "haiku-4-5", agent: "claude", label: "Haiku 4.5", levels: []),
    DaemonChatModel(id: "gpt-5.5", agent: "codex", label: "GPT 5.5", levels: ["low", "high"], defaultLevel: "high"),
]

private func form(_ list: [DaemonChatModel] = models) -> NativeNewChatForm {
    var f = NativeNewChatForm()
    f.setModels(list)
    return f
}

@Suite("The one model control")
struct ModelControlTests {

    @Test func aRunningDuckCannotChangeAgent() {
        let setups = ModelControl.resolvedSetups(models: models)
        let claude = ModelControl.forChat(modelId: "opus-5-5-1m", level: "medium", agent: .claude, record: nil, models: models, setups: setups)
        #expect(!claude.offersCodex && claude.rows.allSatisfy(\.enabled))
        let codex = ModelControl.forChat(modelId: "gpt-5.5", level: "high", agent: .codex, record: nil, models: models, setups: setups)
        // Presets are Claude's: shown, but they cannot apply to a Codex Duck.
        #expect(codex.rows.allSatisfy { !$0.enabled } && codex.choice == .codex && !codex.offersCodex)
        #expect(!codex.custom.offersSplit)
    }

    // MARK: Custom fields

    // MARK: Setup <-> choice

    @Test func theRememberedSetupRoundTrips() throws {
        var f = form()
        f.choose(.custom)
        f.edit(setup: f.modelControl.settingLead("sonnet-5-5"))
        f.edit(setup: f.modelControl.settingRunner("haiku"))
        let r = try #require(f.modelControl.remembered())
        #expect(r == RememberedSetup(preset: "custom", agent: "claude", modelId: "sonnet-5-5", level: "medium", code: "sonnet", run: "haiku", planFirst: false))
        let wire = try JSONEncoder().encode(RememberedSetupBody(setup: r))
        #expect(try JSONDecoder().decode(RememberedSetupBody.self, from: wire).setup == r)
        // Forgetting writes an explicit null.
        let forgot = String(decoding: try JSONEncoder().encode(RememberedSetupBody(setup: nil)), as: UTF8.self)
        #expect(forgot == #"{"setup":null}"#)
        var next = form()
        next.applyRemembered(r)
        #expect(next.modelControl.setup == f.modelControl.setup && next.modelControl.choice == .custom)
        // A model the daemon no longer lists leaves the default alone.
        var gone = form()
        gone.applyRemembered(RememberedSetup(preset: "custom", agent: "claude", modelId: "retired"))
        #expect(gone.modelControl.choice == .preset(.balanced))
    }

    @Test func theDecoderTakesTheDaemonsSetupInTheStartAnswer() throws {
        let json = #"{"may":true,"runsOn":"here","where":"pond","defaults":{"agent":"claude","model":"opus-5-5-1m","setup":{"preset":"best","agent":"claude","modelId":"opus-5-5-1m","level":"high","code":"opus","run":"sonnet","planFirst":false}}}"#
        let answer = try JSONDecoder().decode(PondStartAnswer.self, from: Data(json.utf8))
        #expect(answer.defaults?.setup?.preset == "best")
        let old = try JSONDecoder().decode(PondStartAnswer.self, from: Data(#"{"may":true,"defaults":{"agent":"claude","model":"m"}}"#.utf8))
        #expect(old.defaults?.setup == nil && old.defaults?.model == "m")
    }

    // MARK: Where it is not

}
