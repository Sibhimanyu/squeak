import AppKit
import Heresay
import SqueakMacCore
import SwiftUI

struct AboutSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsModel.self) private var settings
    @Environment(UpdatesModel.self) private var updates
    @State private var uninstalling = false
    @State private var uninstallSize = CGSize(width: 500, height: 560)

    var body: some View {
        @Bindable var settings = settings
        ScrollViewReader { proxy in
        VStack(alignment: .leading, spacing: 22) {
            SettingsCard(title: "Made for your agents", subtitle: "A little duck that keeps work moving.", symbol: "heart") {
                VStack(spacing: 6) {
                    DuckMark(width: 56)
                    Text("Squeak").font(.title2.bold())
                    Text("Version \(AppModel.appVersion)").foregroundStyle(.secondary)
                    Text("A pager for your coding agents. Reads your sessions and lets you answer them.")
                        .multilineTextAlignment(.center).font(.callout).foregroundStyle(.secondary).frame(maxWidth: 320)
                }
                .frame(maxWidth: .infinity).padding(.vertical, 8)
            }
                SettingsCard(title: "Keep Squeak up to date", subtitle: "Choose how new versions arrive on this Mac.", symbol: "arrow.triangle.2.circlepath") {
                    Toggle(isOn: Binding(get: { updates.updater.automaticallyChecks }, set: { updates.updater.automaticallyChecks = $0 })) {
                        Text("Automatically check for updates").frame(maxWidth: .infinity, alignment: .leading)
                    }
                        .disabled(!updates.updater.isActive)
                    Toggle(isOn: $settings.updateAlertsEnabled) {
                        Text("Tell me when an update is available").frame(maxWidth: .infinity, alignment: .leading)
                    }
                    Toggle(isOn: Binding(get: { updates.updater.automaticallyInstalls }, set: { updates.updater.automaticallyInstalls = $0 })) {
                        Text("Download updates automatically").frame(maxWidth: .infinity, alignment: .leading)
                    }
                        .disabled(!updates.updater.isActive)
                    UpdateBanner(updater: updates.updater, style: .settings).id("updateCard")
                    if let note = updates.note { Text(note).foregroundStyle(.secondary) }
                    Button("Check for updates…") { updates.updater.checkForUpdates() }
                    SectionFootnote("Squeak checks once a day and asks before downloading. Turn on automatic downloads and it installs a new version when you quit or relaunch it, then reopens what you had open. Nothing about your chats is sent.")
                }
                if SqueakMacApp.reportsEnabled {
                    SettingsCard(title: "Help make Squeak better", subtitle: "Your feedback reaches a person.", symbol: "bubble.left") {
                        Button("Report a problem…") { ReportRouter.shared.present() }
                        SectionFootnote("Tell us what's broken, confusing or could be better. A person reads every report. Also in Help › Report a problem (⌥⌘R).")
                    }
                }
                SettingsCard(title: "Remove Squeak", subtitle: "Review everything before removing it from this Mac.", symbol: "trash") {
                    Button("Uninstall Squeak…", role: .destructive) { uninstalling = true }
                    SectionFootnote("Hands any extension's app back, removes Squeak's service, hooks and files from this Mac. You see everything first.")
                }
        }
        .toggleStyle(.switch)
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
        .background {
            UninstallPresentationSizeReader { uninstallSize = $0 }
                .frame(width: 0, height: 0)
        }
        .sheet(isPresented: $uninstalling) { UninstallSheet(availableSize: uninstallSize) }
        .onChange(of: updates.updater.highlightTick) { _, _ in
            withAnimation { proxy.scrollTo("updateCard", anchor: .center) }
        }
        .onAppear {
            // Settings opened on this page by "Check for updates…": the card is what they came for.
            if UpdateHighlight.isRecent(last: updates.updater.lastHighlight, now: Date()) {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { withAnimation { proxy.scrollTo("updateCard", anchor: .center) } }
            }
        }
        }
    }
}
