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
    @Test func balancedIsTheDefaultAndTheMockSaysSo() {
        let c = form().modelControl
        #expect(c.choice == .preset(.balanced))
        #expect(c.pillTitle == "Balanced")
        #expect(c.pillDetail == "Opus plans · Sonnet codes")
    }

    @Test func thePillForEachPreset() {
        var f = form()
        f.choose(.preset(.best))
        #expect(f.modelControl.pillTitle == "Best" && f.modelControl.pillDetail == "Opus does it all")
        f.choose(.preset(.save))
        #expect(f.modelControl.pillTitle == "Save usage" && f.modelControl.pillDetail == "Sonnet plans · Haiku codes")
        #expect(f.modelId == "sonnet-5-5" && f.effort == "low")
        f.choose(.preset(.balanced))
        #expect(f.modelControl.pillTitle == "Balanced" && f.modelId == "opus-5-5-1m" && f.effort == "medium")
    }

    @Test func aRenamedPresetKeepsItsOwnName() {
        let prefs = ChatPresetPreferences(defaults: UserDefaults(suiteName: "squeak.mc.\(UUID().uuidString)")!)
        prefs.setTitle("Cheap", for: .save)
        var f = form()
        f.loadPresets(prefs)
        f.choose(.preset(.save))
        #expect(f.modelControl.pillTitle == "Cheap" && f.modelControl.rows.map(\.title) == ["Best", "Balanced", "Cheap"])
    }

    @Test func customReadsLeadAndEffortAndWhoRunsTests() {
        var f = form()
        f.choose(.custom)
        f.edit(setup: f.modelControl.settingCoder(""))
        f.edit(setup: f.modelControl.settingRunner("haiku"))
        f.edit(setup: f.modelControl.settingEffort("high"))
        #expect(f.modelControl.choice == .custom)
        #expect(f.modelControl.pillTitle == "Custom · Opus · high")
        #expect(f.modelControl.pillDetail == "Haiku runs tests")
    }

    @Test func extraHighReadsAsWords() {
        var f = form()
        f.choose(.custom)
        f.edit(setup: f.modelControl.settingEffort("xhigh"))
        #expect(f.modelControl.pillTitle == "Custom · Opus · extra high")
    }

    @Test func theCodexPill() {
        var f = form()
        f.choose(.codex)
        #expect(f.agent == .codex && f.modelId == "gpt-5.5" && f.modelControl.choice == .codex)
        #expect(f.modelControl.pillTitle == "Codex · GPT 5.5 · high" && f.modelControl.pillDetail == nil)
        #expect(f.splitCode == nil && f.splitRun == nil && !f.planFirst)
        // A preset brings Claude back, whole.
        f.choose(.preset(.save))
        #expect(f.agent == .claude && f.modelControl.pillTitle == "Save usage" && f.splitCode == "haiku")
    }

    @Test func theRowsAreThePresetsTheModelsBack() {
        let c = form().modelControl
        #expect(c.rows.map(\.title) == ["Best", "Balanced", "Save usage"])
        #expect(c.rows.map(\.detail) == ["Opus does it all · for hard work", "Opus plans · Sonnet codes · Haiku runs tests", "Sonnet plans · Haiku codes"])
        #expect(c.rows.map(\.checked) == [false, true, false])
        #expect(c.offersCodex)
        // No Claude model listed: no preset rows at all. No Codex model: no Codex row.
        #expect(form(models.filter { $0.agent == "codex" }).modelControl.rows.isEmpty)
        #expect(!form(models.filter { $0.agent == "claude" }).modelControl.offersCodex)
    }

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

    @Test func customEffortsAreOnlyTheModelsOwn() {
        var f = form()
        f.choose(.custom)
        #expect(f.modelControl.custom.efforts.map(\.id) == ["low", "medium", "high", "xhigh"])
        #expect(f.modelControl.custom.efforts.map(\.title) == ["low", "medium", "high", "extra high"])
        f.edit(setup: f.modelControl.settingLead("sonnet-5-5"))
        #expect(f.modelControl.custom.efforts.map(\.id) == ["low", "medium", "high"])
        f.edit(setup: f.modelControl.settingLead("haiku-4-5"))
        #expect(f.modelControl.custom.efforts.isEmpty && f.effort == nil) // a model with no levels hides the row
        // A level the model does not list is refused.
        f.edit(setup: f.modelControl.settingEffort("xhigh"))
        #expect(f.effort == nil)
        f.edit(setup: f.modelControl.settingLead("sonnet-5-5"))
        f.pick(effort: "xhigh")
        #expect(f.effort != "xhigh")
    }

    @Test func changingTheLeadKeepsAValidLevel() {
        var f = form()
        f.choose(.custom)
        f.edit(setup: f.modelControl.settingEffort("xhigh"))
        f.edit(setup: f.modelControl.settingLead("sonnet-5-5"))
        #expect(f.modelId == "sonnet-5-5" && f.effort == "medium") // Sonnet has no extra high: its own default
    }

    @Test func customLeadsAndWorkers() {
        var f = form()
        f.choose(.custom)
        let c = f.modelControl.custom
        #expect(c.leads.map(\.title) == ["Opus", "Sonnet", "Haiku"] && c.leads.map(\.selected) == [true, false, false])
        #expect(c.coders.map(\.title) == ["Same as lead", "Sonnet", "Haiku"])
        #expect(c.runners.map(\.title) == ["Same as lead", "Sonnet", "Haiku"])
        #expect(c.offersSplit)
        // A worker the setup already names is never hidden (Best codes with Opus).
        var best = form()
        best.choose(.preset(.best))
        #expect(best.modelControl.custom.coders.map(\.title) == ["Same as lead", "Sonnet", "Haiku", "Opus"])
        #expect(best.modelControl.custom.coders.last?.selected == true)
    }

    @Test func askBeforeChangesIsPlanFirst() {
        var f = form()
        f.choose(.custom)
        f.edit(setup: f.modelControl.settingAskBeforeChanges(true))
        #expect(f.planFirst && f.mode == .plan && f.modelControl.custom.askBeforeChanges)
        f.edit(setup: f.modelControl.settingAskBeforeChanges(false))
        #expect(!f.planFirst && f.mode == .skipApprovals)
    }

    @Test func editingAPresetMakesItCustomAndAPresetAgainRestoresIt() {
        var f = form()
        f.edit(setup: f.modelControl.settingCoder("haiku")) // Balanced, but Haiku codes
        #expect(f.modelControl.choice == .custom && f.modelControl.pillTitle == "Custom · Opus · medium")
        f.choose(.preset(.balanced))
        #expect(f.modelControl.choice == .preset(.balanced) && f.splitCode == "sonnet")
    }

    // MARK: Setup <-> choice

    @Test func aPresetsSetupReadsBackAsThatPreset() {
        let setups = ModelControl.resolvedSetups(models: models)
        let c = form().modelControl
        for p in ModelControl.presetOrder {
            let s = c.setup(for: .preset(p))
            #expect(s == setups[p])
            #expect(ModelControl.choice(of: s!, agent: .claude, setups: setups) == .preset(p))
        }
        var edited = setups[.save]!
        edited.run = nil
        #expect(ModelControl.choice(of: edited, agent: .claude, setups: setups) == .custom)
        #expect(ModelControl.choice(of: ChatSetup(modelId: "gpt-5.5"), agent: .codex, setups: setups) == .codex)
        #expect(ModelChoice(key: ModelChoice.preset(.save).key) == .preset(.save) && ModelChoice(key: "codex") == .codex && ModelChoice(key: "custom") == .custom)
        #expect(ModelChoice(key: "fast") == nil)
    }

    @Test func aDucksChoiceIsWhatItWasStartedWithUntilEditedAway() {
        let setups = ModelControl.resolvedSetups(models: models)
        let save = setups[.save]!
        let record = ChatSplitRecord(preset: .save, setup: save, pending: false)
        let on = ModelControl.forChat(modelId: save.modelId, level: save.level, agent: .claude, record: record, models: models, setups: setups)
        #expect(on.choice == .preset(.save) && on.pillTitle == "Save usage")
        // The level was changed by hand in the chat: the record no longer matches, so it is no preset.
        let moved = ModelControl.forChat(modelId: save.modelId, level: "high", agent: .claude, record: record, models: models, setups: setups)
        #expect(moved.choice == .custom)
        let never = ModelControl.forChat(modelId: "opus-5-5-1m", level: "medium", agent: .claude, record: nil, models: models, setups: setups)
        #expect(never.choice == .custom && never.pillTitle == "Custom · Opus · medium")
    }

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

    @Test func aRememberedPresetFollowsThePresetAsItIsNow() {
        var f = form()
        f.applyRemembered(RememberedSetup(preset: "save", agent: "claude", modelId: "old-model"))
        #expect(f.modelControl.choice == .preset(.balanced)) // its model is gone: the default stands
        var g = form()
        g.applyRemembered(RememberedSetup(preset: "save", agent: "claude", modelId: "sonnet-5-5", level: "low"))
        #expect(g.modelControl.choice == .preset(.save) && g.splitCode == "haiku")
    }

    @Test func theDecoderTakesTheDaemonsSetupInTheStartAnswer() throws {
        let json = #"{"may":true,"runsOn":"here","where":"pond","defaults":{"agent":"claude","model":"opus-5-5-1m","setup":{"preset":"best","agent":"claude","modelId":"opus-5-5-1m","level":"high","code":"opus","run":"sonnet","planFirst":false}}}"#
        let answer = try JSONDecoder().decode(PondStartAnswer.self, from: Data(json.utf8))
        #expect(answer.defaults?.setup?.preset == "best")
        let old = try JSONDecoder().decode(PondStartAnswer.self, from: Data(#"{"may":true,"defaults":{"agent":"claude","model":"m"}}"#.utf8))
        #expect(old.defaults?.setup == nil && old.defaults?.model == "m")
    }

    @Test func aMidChatChangeIsWhatThePondRemembers() {
        let setup = ChatSetup(modelId: "sonnet-5-5", level: "low", code: "haiku")
        let preset = ModelControl.remembered(afterChatChange: .save, agent: .claude, setup: setup)
        #expect(preset?.preset == "save" && preset?.modelId == "sonnet-5-5" && preset?.code == "haiku")
        let custom = ModelControl.remembered(afterChatChange: .custom, agent: .claude, setup: setup)
        #expect(custom?.preset == "custom")
        let codex = ModelControl.remembered(afterChatChange: .custom, agent: .codex, setup: ChatSetup(modelId: "gpt-x", level: "high"))
        #expect(codex?.preset == "codex" && codex?.agent == "codex")
        #expect(ModelControl.remembered(afterChatChange: .save, agent: .claude, setup: ChatSetup()) == nil)
    }

    // MARK: Where it is not

    @Test func theRoomComposerAndTheQuickSendPopupHaveNoModelControl() throws {
        let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("Sources/SqueakMac")
        for file in ["Room/RoomComposer.swift", "Room/RoomChannelViews.swift", "PopupHome.swift", "Stage/StagePromptBar.swift"] {
            let text = try String(contentsOf: sources.appendingPathComponent(file), encoding: .utf8)
            #expect(!text.contains("ModelControl") && !text.contains("NativeModelMenu") && !text.contains("squeakModelPicker"), "\(file)")
        }
    }
}
