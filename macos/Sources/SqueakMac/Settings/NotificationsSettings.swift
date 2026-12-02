import AppKit
import SqueakMacCore
import SwiftUI

/// Settings › Notifications: this Mac's banners, then what each set-up channel may push.
struct NotificationsSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsModel.self) private var settings
    @State private var bannersShown: Bool?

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
        .task { bannersShown = await Notifier.shared.bannersShown(); await model.channels.refresh() }
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            Task { bannersShown = await Notifier.shared.bannersShown() }
        }
    }
}
