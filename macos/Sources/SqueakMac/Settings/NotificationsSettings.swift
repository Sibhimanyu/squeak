import AppKit
import SqueakMacCore
import SwiftUI

/// Settings › Notifications: this Mac's banners, then what each set-up channel may push.
struct NotificationsSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsModel.self) private var settings
    @State private var bannersShown: Bool?
    @State private var choices: NotificationChoicesReading?
    @State private var choicesError: String?

    /// The choices, only while the daemon says it applies them (its `notificationChoices` flag).
    private var choicesShown: NotificationChoices? { choices?.enabled == true ? choices?.choices : nil }

    /// Shows the new value at once, saves only that key, then takes the daemon's answer; a refusal puts the toggle back
    /// and shows the daemon's sentence.
    private func save(_ key: NotificationChoiceKey, _ on: Bool) {
        guard let before = choices else { return }
        choices?.choices = before.choices.setting(key, on)
        choicesError = nil
        Task {
            do { choices = try await model.nativeHost.setNotificationChoice(key, on) }
            catch {
                choices = before
                choicesError = (error as? NativeHostError)?.reason ?? "Squeak couldn't save that choice."
            }
        }
    }

    var body: some View {
        Group {
            do {
                @Bindable var settings = settings
                VStack(alignment: .leading, spacing: 22) {
                    SettingsCard(title: "On this Mac", subtitle: "A timely nudge when your attention can move work forward.", symbol: "bell.badge") {
                        Toggle(isOn: $settings.notificationsEnabled) {
                            Text("Session alerts").font(Typo.label).frame(maxWidth: .infinity, alignment: .leading)
                        }
                            .disabled(!Bundled.isApp)
                        if settings.notificationsEnabled, bannersShown == false {
                            PermissionExplainer(kind: .notifications)
                        }
                        SectionFootnote("Approvals, questions, plans to review, errors, and finished chats you can reply to. Reply to a finished chat from the notification itself.")
                    }
                    if let choices = choicesShown {
                        SettingsCard(title: "What notifies me", subtitle: "Choose which moments in your Ponds reach you.", symbol: "bell") {
                            ForEach(NotificationChoices.rows) { row in
                                Toggle(isOn: Binding(get: { choices.isOn(row.key) }, set: { save(row.key, $0) })) {
                                    VStack(alignment: .leading, spacing: 4) {
                                        Text(row.title).font(Typo.label).foregroundStyle(Theme.ink)
                                        if let detail = row.detail {
                                            Text(detail).font(Typo.body).foregroundStyle(Theme.muted).fixedSize(horizontal: false, vertical: true)
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                            if let choicesError { Footnote(choicesError) }
                        }
                    }
                    ForEach(NotifyChannel.allCases, id: \.self) { NotificationsSection(channel: $0) }
                    if model.channels.notify?.shown.isEmpty ?? true {
                        SettingsCard(title: "Take updates with you", subtitle: "Connect a channel to choose which moments reach you away from this Mac.", symbol: "paperplane") {
                            HStack {
                                Button("Set up Telegram") { model.openSettingsInPlace(.telegram) }.buttonStyle(SecondaryButtonStyle())
                                Button("Set up Zoho Cliq") { model.openSettingsInPlace(.cliq) }.buttonStyle(SecondaryButtonStyle())
                            }
                        }
                    }
                }
                .toggleStyle(.switch)
                .padding(.horizontal, 24)
                .padding(.bottom, 28)
            }
        }
        .task {
            bannersShown = await Notifier.shared.bannersShown()
            choices = (try? await model.nativeHost.notificationChoices()) ?? nil
            await model.channels.refresh()
        }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { bannersShown = await Notifier.shared.bannersShown() }
        }
    }
}
