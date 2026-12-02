import SqueakMacCore
import SwiftUI

/// Settings › Agents › Messages: what Send does while the agent works.
struct MessagesSettings: View {
    @Environment(AppModel.self) private var model
    @State private var connectors: Bool?
    @State private var decider: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 22) {
            SettingsCard(title: "Sending", subtitle: "What a message does when the agent is already working.", symbol: "paperplane") {
                SendDefaultPicker(model: model)
            }
            if let on = connectors {
                SettingsCard(title: "Agents", subtitle: "What Squeak chats can reach.", symbol: "puzzlepiece.extension") {
                    Toggle(isOn: Binding(get: { on }, set: { v in
                        connectors = v
                        Task { if (try? await model.nativeHost.setClaudeAiConnectors(v)) != true { connectors = await (try? model.nativeHost.claudeAiConnectors()) ?? !v } }
                    })) {
                        Text("Use my claude.ai connectors in Squeak chats").font(Typo.label).foregroundStyle(Theme.ink)
                    }
                    .toggleStyle(.switch)
                    SectionFootnote("Connectors from your claude.ai account (like Google Drive or Figma). Off keeps chats to Squeak's own tools and your project's.")
                }
            }
            if let choice = decider {
                SettingsCard(title: "Routing", subtitle: "How Squeak picks a Duck for a new Task.", symbol: "arrow.triangle.branch") {
                    SqueakPicker("When it is a close call, ask", selection: Binding(
                        get: { choice },
                        set: { v in
                            decider = v
                            Task { if (try? await model.nativeHost.setDeciderModel(v)) != true { decider = await (try? model.nativeHost.deciderModel()) ?? choice } }
                        }
                    )) {
                        SqueakChoice(title: "This Mac", value: "on-device")
                        SqueakChoice(title: "Haiku", value: "haiku")
                    }
                    SectionFootnote("This Mac uses Apple Intelligence on the device, so nothing leaves it. When it is off or can't answer, Squeak asks Haiku instead.")
                }
            }
        }
        .task {
            connectors = (try? await model.nativeHost.claudeAiConnectors()) ?? nil
            decider = (try? await model.nativeHost.deciderModel()) ?? nil
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
    }
}


/// "When the agent is working, Send…": the daemon's shared queue/steer default, also used by the phone.
private struct SendDefaultPicker: View {
    let model: AppModel

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                SqueakPicker("When the agent is working, Send…", selection: Binding(
                    get: { model.sendDefault.mode }, set: { mode in Task { await model.setSendDefault(mode) } }
                )) {
                    SqueakChoice(title: "Queue it", value: SendMode.queue)
                    SqueakChoice(title: "Steer it", value: SendMode.steer)
                }
                .disabled(model.sendDefaultLoad != .ready)
                if model.sendDefaultLoad == .loading { ProgressView().controlSize(.small) }
            }
            switch model.sendDefaultLoad {
            case .loading: SectionFootnote("Reading it from Squeak…")
            case .unavailable(let why): SectionFootnote(why)
            case .ready: SectionFootnote("Queue waits for the turn to end. Steer goes into the turn in progress. The Send button and ↵ follow this; ⌘↵ does the other while the agent works. Steer is the default until you pick.")
            }
        }
        .task { await model.loadSendDefault() }
    }
}
