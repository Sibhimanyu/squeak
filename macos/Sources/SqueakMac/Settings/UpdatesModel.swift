import Foundation
import Observation
import SqueakMacCore

/// Update availability, the alert and the "Updated to 2.x" note behind one model (05.19). It owns the Sparkle driver
/// (`AppUpdater`, unchanged) and the one-notification-per-version rule; the install wait stays in
/// `UpdateInstallController`, started from here. Owned by `AppModel` (`model.updates`) and passed by environment.
@MainActor @Observable
final class UpdatesModel {
    let updater = AppUpdater()
    /// "Updated to 2.x", shown in the panel after a relaunch into a new version until dismissed.
    private(set) var note: String?

    @ObservationIgnored private let settings: SettingsModel
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let demoMode: Bool
    @ObservationIgnored private let captureMode: Bool

    init(settings: SettingsModel, defaults: UserDefaults = .standard, demoMode: Bool, captureMode: Bool) {
        self.settings = settings
        self.defaults = defaults
        self.demoMode = demoMode
        self.captureMode = captureMode
        settings.onUpdateAlertsChanged = { [weak self] in self?.stateChanged() }
    }

    /// The dot on the menu-bar mark.
    var badgeShown: Bool {
        UpdateAlert.badgeShown(available: updater.availableVersion, ready: updater.readyVersion, switchOn: settings.updateAlertsEnabled)
    }

    /// Hooks the updater's change callback to the alert; called once at start.
    func startWatching() { updater.onChange = { [weak self] in self?.stateChanged() } }

    /// One notification per new version, remembered across launches. Never in capture or demo runs.
    func stateChanged() {
        guard !captureMode, !demoMode, Bundled.isApp else { return }
        guard let post = UpdateAlert.toPost(
            available: updater.availableVersion, ready: updater.readyVersion,
            lastNotified: defaults.string(forKey: SettingsDefaults.updateNotifiedVersion), skipped: updater.skippedVersion,
            switchOn: settings.updateAlertsEnabled, notificationsOn: settings.notificationsEnabled) else { return }
        defaults.set(post.version, forKey: SettingsDefaults.updateNotifiedVersion)
        Notifier.shared.postUpdate(UpdateAlert.payload(
            version: post.version, downloaded: post.downloaded, notes: post.downloaded ? updater.readyNotes : updater.availableNotes))
    }

    /// The version an install would put on: the one found, else the one downloaded.
    var offeredVersion: String? { updater.availableVersion ?? updater.readyVersion }

    /// Picks an install wait back up after a relaunch.
    func resumeInstallWait() {
        UpdateInstallController.shared.resume(
            offeredVersion: { [weak self] in self?.offeredVersion },
            perform: { [weak self] in self?.updater.installWhenReady() })
    }

    func dismissNote() { note = nil }

    /// A demo run shows the note without a relaunch.
    func installDemoNote(_ text: String) {
        guard demoMode else { return }
        note = text
    }

    /// First launch of a new version: say so.
    func announceUpdated(to version: String) { note = "Updated to \(version)" }
}
