import SqueakMacCore
import SwiftUI

/// Settings › Agents › Models & presets: the thread presets every surface shares.
struct ModelsSettings: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            chatPresetSettings
        }
        .toggleStyle(.switch)
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
    }

    private var presetPreferences: ChatPresetPreferences { ChatPresetPreferences() }
    @State private var chatModels: [DaemonChatModel] = []
    /// Presets are shared by every surface and are Claude's: Codex threads keep their plain model picker.
    private let presetAgent: NewChatAgent = .claude
    @State private var presetRefresh = 0
    @State private var draftPresetNames: [String: String] = [:]
    @State private var expandedPresets: Set<ChatPreset> = []

    private var chatPresetSettings: some View {
        SettingsCard(title: "New duck presets", subtitle: "Three starting points that mix Claude models by role. Pick one when you start a duck.", symbol: "sparkles") {
            if chatModels.isEmpty {
                SectionFootnote("The models this Mac can use load once the Squeak service is running.")
            } else {
                ForEach([ChatPreset.best, .balanced, .save], id: \.self) { preset in
                    presetEditor(preset)
                }
            }
            SectionFootnote("Shared with your iPhone and the web through Squeak. Codex ducks keep the plain model picker.")
        }
        .task {
            await model.syncChatPresets()
            draftPresetNames = [:]
            presetRefresh += 1
            chatModels = await model.newChatModels()
            for preset in [ChatPreset.best, .balanced, .save] where draftPresetNames[preset.rawValue] == nil {
                draftPresetNames[preset.rawValue] = presetPreferences.title(for: preset)
            }
        }
    }

    private func presetEditor(_ preset: ChatPreset) -> some View {
        let list = ChatPresets.models(chatModels, presetAgent)
        let preferences = presetPreferences
        let initial = preferences.setup(for: preset, agent: presetAgent, models: chatModels)
            ?? ChatPresets.setup(for: preset, agent: presetAgent, models: chatModels)
            ?? ChatPresets.setup(for: .best, agent: presetAgent, models: chatModels)
        return DisclosureGroup(isExpanded: Binding(
            get: { expandedPresets.contains(preset) },
            set: { if $0 { expandedPresets.insert(preset) } else { expandedPresets.remove(preset) } }
        )) {
            VStack(alignment: .leading, spacing: 14) {
                HStack {
                    Text("Customize this preset").font(Typo.label).foregroundStyle(Theme.muted)
                    Spacer()
                    Button("Restore defaults") {
                        preferences.restoreDefaults(for: preset, agent: presetAgent)
                        draftPresetNames[preset.rawValue] = preset.title
                        presetRefresh += 1
                    }
                    .buttonStyle(.link)
                    .accessibilityLabel("Restore \(preset.title) defaults")
                }
                LabeledContent("Name") {
                    TextField("Name shown in New chat", text: Binding(
                        get: { draftPresetNames[preset.rawValue] ?? preferences.title(for: preset) },
                        set: { draftPresetNames[preset.rawValue] = $0; preferences.setTitle($0, for: preset) }
                    ))
                    .textFieldStyle(.roundedBorder)
                    .accessibilityLabel("Name shown in New chat")
                }
                if let initial {
                    VStack(alignment: .leading, spacing: 9) {
                        SqueakPicker("Plans and talks", selection: settingBinding(preset, initial: initial, keyPath: \.modelId)) {
                            SqueakOptions(list) { model in SqueakChoice(title: model.label, value: Optional(model.id)) }
                        }
                        if let selected = list.first(where: { $0.id == initial.modelId }), !selected.levels.isEmpty {
                            SqueakPicker("Thinking", selection: settingBinding(preset, initial: initial, keyPath: \.level)) {
                                SqueakOptions(selected.levels, id: \.self) { SqueakChoice(title: DaemonChatModel.levelName($0), value: Optional($0)) }
                            }
                        }
                        do {
                            SqueakPicker("Codes", selection: settingBinding(preset, initial: initial, keyPath: \.code)) {
                                SqueakChoice(title: "Same model", value: String?.none)
                                SqueakOptions(ChatWorker.all) { SqueakChoice(title: $0.label, value: Optional($0.id)) }
                            }
                            SqueakPicker("Runs commands", selection: settingBinding(preset, initial: initial, keyPath: \.run)) {
                                SqueakChoice(title: "Same model", value: String?.none)
                                SqueakOptions(ChatWorker.all) { SqueakChoice(title: $0.label, value: Optional($0.id)) }
                            }
                            Toggle(isOn: Binding(
                                get: { presetPreferences.setup(for: preset, agent: presetAgent, models: chatModels)?.planFirst ?? initial.planFirst },
                                set: { value in updateSetup(preset, initial: initial) { $0.planFirst = ChatSetupEdit.planFirst(value, code: $0.code, run: $0.run) } }
                            )) {
                                SettingsControlLabel(title: "Plan first", detail: "Review the plan before delegated work begins.")
                            }
                        }
                    }
                    .id(presetRefresh)
                }
            }
            .padding(.top, 16)
        } label: {
            ChatPresetSummary(preset: preset, name: preferences.title(for: preset), model: list.first(where: { $0.id == initial?.modelId })?.label)
        }
        .padding(16)
        .background(Theme.surfaceRaised.opacity(0.65), in: RoundedRectangle(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).strokeBorder(Theme.line) }
    }

    private func settingBinding<Value>(_ preset: ChatPreset, initial: ChatSetup, keyPath: WritableKeyPath<ChatSetup, Value>) -> Binding<Value> {
        Binding(get: { presetPreferences.setup(for: preset, agent: presetAgent, models: chatModels).map { $0[keyPath: keyPath] } ?? initial[keyPath: keyPath] }, set: { value in
            updateSetup(preset, initial: initial) { $0[keyPath: keyPath] = value }
        })
    }

    private func updateSetup(_ preset: ChatPreset, initial: ChatSetup, mutate: (inout ChatSetup) -> Void) {
        var setup = presetPreferences.setup(for: preset, agent: presetAgent, models: chatModels) ?? initial
        mutate(&setup)
        presetPreferences.setSetup(setup, for: preset, agent: presetAgent, models: chatModels)
        presetRefresh += 1
    }
}
