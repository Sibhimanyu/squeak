import AppKit
import SqueakMacCore
import SwiftUI

struct GeneralSettings: View {
    @Environment(AppModel.self) private var model
    @Environment(SettingsModel.self) private var settings
    private let hotKeys = HotKeyCenter.shared
    private let floatingDuck = FloatingDuckController.shared
    private let layoutPreference = MacLayoutPreference.shared
    @State private var loginOn = LoginItem.isEnabled
    @State private var loginError: String?

    var body: some View {
        @Bindable var model = model
        VStack(alignment: .leading, spacing: 22) {
            SettingsCard(title: "Always close by", subtitle: "Choose how Squeak fits into your day.", symbol: "sun.max") {
                Toggle(isOn: Binding(
                    get: { loginOn },
                    set: { on in
                        do {
                            try LoginItem.set(on)
                            loginOn = LoginItem.isEnabled
                            loginError = nil
                        } catch {
                            loginOn = LoginItem.isEnabled
                            loginError = error.localizedDescription
                        }
                    }
                )) {
                    SettingsControlLabel(title: "Open at login", detail: "Have Squeak ready when you sign in to this Mac.")
                }
                .disabled(!Bundled.isApp)
                if let loginError { SectionFootnote(loginError) }
                else if !Bundled.isApp { SectionFootnote("Available when running the Squeak app, not from a build folder.") }
                Divider().overlay(Theme.line)
                Toggle(isOn: Binding(
                    get: { floatingDuck.isEnabled },
                    set: { floatingDuck.setEnabled($0) }
                )) {
                    SettingsControlLabel(title: "Floating duck", detail: "A movable shortcut to your sessions, across every Space.")
                }
                .disabled(model.captureMode || model.demoMode)
                LabeledContent("Show or hide duck", value: "⌃⌥ H")
                if let error = hotKeys.duckShortcutError { SectionFootnote(error) }
            }
            SettingsCard(title: "Layout", subtitle: "Choose how the window is laid out.", symbol: "rectangle.3.group") {
                Toggle(isOn: Binding(get: { !layoutPreference.isNew }, set: { layoutPreference.isNew = !$0 })) {
                    SettingsControlLabel(title: "Classic layout", detail: "The earlier layout with tabs, the inspector and the bottom dock.")
                }
            }
            SettingsCard(title: "Disk", subtitle: "Streams leave folders and branches behind. See them with their sizes and clean up what is safe.", symbol: "internaldrive") {
                Button("Clean up disk\u{2026}") { DiskCleanupCenter.shared.open() }.buttonStyle(SecondaryButtonStyle())
                SectionFootnote("Folders go to the Trash, never straight to deletion. Anything with unsaved work is left unticked.")
            }
            SettingsCard(title: "Quick message", subtitle: "Reach a session from any app, without losing your place.", symbol: "keyboard") {
                SqueakPicker("Keyboard shortcut", selection: Binding(get: { settings.hotKeyID ?? "" }, set: { settings.hotKeyID = $0.isEmpty ? nil : $0 })) {
                    SqueakOptions(HotKeyPreset.all) { preset in
                        SqueakChoice(title: preset.title, value: preset.id).accessibilityLabel(preset.title)
                    }
                    SqueakChoice(title: "None", value: "")
                }
                if hotKeys.needsInputMonitoring {
                    PermissionExplainer(kind: .inputMonitoring, onGranted: { hotKeys.recheck() })
                }
                SectionFootnote(HotKeyFootnote.choose(
                    registrationError: hotKeys.registrationError, needsInputMonitoring: hotKeys.needsInputMonitoring,
                    hotKeyID: settings.hotKeyID).text)
            }
        }
        .toggleStyle(.switch)
        .padding(.horizontal, 24)
        .padding(.bottom, 28)
    }


    static func openNotificationSettings() {
        let id = Bundle.main.bundleIdentifier ?? "com.squeak.mac"
        if let url = URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=\(id)") {
            NSWorkspace.shared.open(url)
        }
    }
}
