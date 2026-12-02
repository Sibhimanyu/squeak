import Foundation
import Observation
import SqueakMacCore

/// The preferences a person sets in Settings and the app remembers across launches (05.19): the quick-message
/// shortcut, the notification switches, the update-alert switch and whether first-run setup was finished.
/// Persisted in UserDefaults under `SettingsDefaults` keys; nothing sensitive. Owned by `AppModel` (`model.settings`)
/// and passed to every window root by environment; views read `@Environment(SettingsModel.self)`.
@MainActor @Observable
final class SettingsModel {
    var hotKeyID: String? {
        didSet {
            defaults.set(HotKeyPreference.storedValue(for: hotKeyID), forKey: SettingsDefaults.hotKey)
            HotKeyCenter.shared.register(HotKeyPreset.preset(id: hotKeyID))
        }
    }
    var notificationsEnabled: Bool { didSet { defaults.set(notificationsEnabled, forKey: SettingsDefaults.notifications) } }
    var notificationsShowNames: Bool { didSet { defaults.set(notificationsShowNames, forKey: SettingsDefaults.notificationNames) } }
    /// "Tell me when an update is available": the dot on the menu-bar mark and the one notification per version.
    var updateAlertsEnabled: Bool {
        didSet {
            defaults.set(updateAlertsEnabled, forKey: SettingsDefaults.updateAlerts)
            onUpdateAlertsChanged?()
        }
    }
    var onboardingDone: Bool { didSet { defaults.set(onboardingDone, forKey: SettingsDefaults.onboardingDone) } }

    /// Squeak offers once to open at login; true while the offer shows in the panel.
    var launchOfferPending = false

    /// The Updates model re-reads the updater when the switch flips (set by `UpdatesModel`).
    @ObservationIgnored var onUpdateAlertsChanged: (() -> Void)?
    @ObservationIgnored private let defaults: UserDefaults

    /// `quiet` is a demo or capture run: it reads the stored values like any run (the writes are the same as ever) but
    /// never records the one-time shortcut move.
    init(defaults: UserDefaults = .standard, quiet: Bool) {
        self.defaults = defaults
        hotKeyID = HotKeyPreference.resolve(stored: defaults.string(forKey: SettingsDefaults.hotKey),
                                            alreadyMigrated: defaults.bool(forKey: HotKeyPreference.migrationKey))
        notificationsEnabled = SettingsDefaults.notificationsEnabled(stored: defaults.object(forKey: SettingsDefaults.notifications) as? Bool)
        notificationsShowNames = defaults.bool(forKey: SettingsDefaults.notificationNames)
        updateAlertsEnabled = SettingsDefaults.updateAlertsEnabled(stored: defaults.object(forKey: SettingsDefaults.updateAlerts) as? Bool)
        onboardingDone = defaults.bool(forKey: SettingsDefaults.onboardingDone)
        if !quiet {
            defaults.set(true, forKey: HotKeyPreference.migrationKey)
            defaults.set(HotKeyPreference.storedValue(for: hotKeyID), forKey: SettingsDefaults.hotKey)
        }
    }

    // MARK: Launch at login

    /// After the first connection: offer opening at login once, unless it is on or the offer was answered.
    func offerLaunchAtLoginIfNeeded() {
        if !defaults.bool(forKey: SettingsDefaults.launchOffered), !LoginItem.isEnabled, Bundled.isApp { launchOfferPending = true }
    }

    func answerLaunchOffer(enable: Bool) {
        defaults.set(true, forKey: SettingsDefaults.launchOffered)
        launchOfferPending = false
        if enable { try? LoginItem.set(true) }
    }
}
