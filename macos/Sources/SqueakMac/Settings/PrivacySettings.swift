import SqueakMacCore
import SwiftUI

struct PrivacySettings: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsModel.self) private var settings
    @State private var confirm = false

    var body: some View {
        @Bindable var settings = settings
        VStack(alignment: .leading, spacing: 22) {
            SettingsCard(title: "Notification privacy", subtitle: "Choose how much a glance at your screen reveals.", symbol: "eye.slash") {
                Toggle(isOn: $settings.notificationsShowNames) {
                    Text("Show session names in notifications").font(Typo.label).frame(maxWidth: .infinity, alignment: .leading)
                }
                SectionFootnote("Off by default. With this off, notifications don't name the session. With it on, they also show what an agent is asking; never other message text.")
            }
            SettingsCard(title: "Crash and problem reports", subtitle: "What Squeak sends to be fixed.", symbol: "exclamationmark.bubble") {
                SectionFootnote("If Squeak crashes or a setup step fails, diagnostics are sent through Heresay automatically; anything else is sent only when you press Report and send it.")
            }
            SettingsCard(title: "Message cache", subtitle: "Your local history stays encrypted on this Mac.", symbol: "lock.shield") {
                SectionFootnote(model.cacheNotice ?? "Messages are encrypted on this Mac, kept 14 days, up to 50 MB.")
                Button("Purge cache…", role: .destructive) { confirm = true }
                    .buttonStyle(DestructiveButtonStyle())
            }
        }
        .toggleStyle(.switch)
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
        .confirmationDialog("Delete the message cache and its encryption key?", isPresented: $confirm) {
            Button("Delete cache", role: .destructive) { Task { await model.purgeCache() } }
        } message: {
            Text("Drafts stored with it are deleted too. Nothing in the chat's own app changes.")
        }
    }
}
