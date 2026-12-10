import Foundation

// 05.19: the rules the Settings, Updates and Voice feature models and the Settings views follow, pure and tested here.

/// The UserDefaults keys and first-launch values of the persisted preferences `SettingsModel` holds.
public enum SettingsDefaults {
    public static let hotKey = "hotKey"
    public static let notifications = "notifications"
    public static let notificationNames = "notificationNames"
    public static let updateAlerts = "updateAlerts"
    public static let onboardingDone = "onboardingDone"
    /// Set once the launch-at-login offer was answered.
    public static let launchOffered = "launchOffered"
    /// The version an update notification was last posted for, across launches (the Updates model owns it).
    public static let updateNotifiedVersion = "updateNotifiedVersion"

    /// Session alerts are on until the person turns them off.
    public static func notificationsEnabled(stored: Bool?) -> Bool { stored ?? true }
    /// "Tell me when an update is available" is on until the person turns it off.
    public static func updateAlertsEnabled(stored: Bool?) -> Bool { stored ?? true }
}

/// The Settings sidebar's search: which sections of which groups match the typed words.
public enum SettingsSearch {
    /// `shown` is the extensions whose pages the sidebar lists (the Extensions group shows only those). Every typed word
    /// must appear in a section's title, subtitle or aliases.
    /// `cloud` is the daemon's `/state.cloud`: false hides the pages that need the hosted cloud (`SettingsSection.needsCloud`).
    public static func groups(shown: [SettingsSection], query: String, cloud: Bool = true) -> [(group: SettingsSection.Group, sections: [SettingsSection])] {
        let terms = query.split(whereSeparator: \.isWhitespace).map(String.init)
        let groups = SettingsSection.titledGroups.map { group in
            (group, (group == .extensions ? group.sections.filter { shown.contains($0) } : group.sections).filter { cloud || !$0.needsCloud })
        }.filter { !$0.1.isEmpty }
        guard !terms.isEmpty else { return groups.filter { !$0.1.isEmpty } }
        return groups.compactMap { group, sections in
            let matches = sections.filter { section in
                let haystack = ([section.title, section.subtitle] + section.searchAliases).joined(separator: " ").localizedLowercase
                return terms.allSatisfy { haystack.contains($0.localizedLowercase) }
            }
            return matches.isEmpty ? nil : (group, matches)
        }
    }
}

extension SettingsSection {
    /// The line under a page's title (and searched by the sidebar).
    public var subtitle: String {
        switch self {
        case .ponds: "Each pond\u{2019}s look, people, invites and how agents work in it."
        case .account: "Sign in to see this Mac from your browser and iPhone, and whether it is connected."
        case .models: "The starting points for new ducks, shared with your iPhone and the web."
        case .messages: "What a message does when the agent is already working."
        case .general: "Make Squeak feel right on this Mac."
        case .service: "The local connection that follows your sessions, and details for when you need a hand."
        case .notifications: "Choose what reaches you here and on your channels."
        case .awake: "Keep this Mac reachable while you’re away."
        case .addons: "Everything Squeak can work with, each added or removed the same way."
        case .hostLink: "See and answer Conductor's chats from Squeak."
        case .rasanai: "Answer a RasanAI film's director from Squeak."
        case .connections: "See the services and channels Squeak can reach."
        case .telegram: "Send updates to a private Telegram chat."
        case .cliq: "Send updates and receive replies through Zoho Cliq."
        case .iphone: "The iPhones and browsers signed in to your account, and what they can do."
        case .voice: "Choose where Squeak rings when an agent is waiting for you."
        case .privacy: "Control what Squeak keeps on this Mac."
        case .about: "Version, credits, and project links."
        }
    }

    /// Words the sidebar search also matches.
    public var searchAliases: [String] {
        switch self {
        case .account: ["sign in", "login", "email", "google", "zoho", "web", "browser", "cloud", "relay", "firebase", "catalyst", "server", "connect", "reconnect", "squeak"]
        case .ponds: ["pond", "project", "colour", "icon", "members", "invite", "people", "labels", "streams"]
        case .models: ["model", "preset", "thinking", "effort", "plan first", "claude", "codex", "new duck"]
        case .messages: ["send", "sending", "queue", "steer"]
        case .general: ["general", "shortcut", "hotkey", "floating duck", "login", "launch", "quick message"]
        case .service: ["daemon", "diagnostics", "status", "hooks", "ready", "log"]
        case .notifications: ["alerts", "banners", "push"]
        case .awake: ["sleep", "power", "lid", "keep mac awake"]
        case .addons: ["extension", "add-on", "addon", "integration", "plugin", "conductor", "rasanai", "telegram", "cliq", "calls", "workspace", "project", "agent"]
        case .hostLink: ["workspace", "project", "agent", "extension"]
        case .rasanai: ["film", "director", "extension"]
        case .connections: ["status", "connection"]
        case .telegram: ["channel", "bot"]
        case .cliq: ["zoho", "channel", "bot"]
        case .iphone: ["phone", "iphone", "browser", "web", "mobile", "device", "remove", "approve"]
        case .voice: ["call", "ring", "phone"]
        case .privacy: ["cache", "messages", "data", "delete"]
        case .about: ["version", "credits", "updates", "update", "feedback", "uninstall", "remove"]
        }
    }
}

/// The line under General › Quick message's shortcut picker.
public enum HotKeyFootnote: Equatable, Sendable {
    case error(String)
    case needsInputMonitoring
    case combination
    case doubleTap(key: String)

    public static func choose(registrationError: String?, needsInputMonitoring: Bool, hotKeyID: String?) -> HotKeyFootnote {
        if let registrationError { return .error(registrationError) }
        if needsInputMonitoring { return .needsInputMonitoring }
        if hotKeyID == QuickShortcut.controlShiftSpace || hotKeyID == QuickShortcut.optionSpace { return .combination }
        return .doubleTap(key: hotKeyID == QuickShortcut.doubleOption ? "Option" : "Control")
    }

    public var text: String {
        switch self {
        case .error(let e): e
        case .needsInputMonitoring: "Until it's allowed, ⌃⇧ Space opens the quick message. If you just allowed it and nothing changed, relaunch Squeak."
        case .combination: "A key combination from any app, with no special permission. Pick a different one if an app already uses it."
        case .doubleTap(let key): "Tap \(key) twice, quickly and on its own, from any app. Holding \(key) to use it with another key never counts."
        }
    }
}

/// About's update card is scrolled to when Settings was opened by "Check for updates…" a moment ago.
public enum UpdateHighlight {
    public static let window: TimeInterval = 2
    public static func isRecent(last: Date, now: Date) -> Bool { now.timeIntervalSince(last) < window }
}

extension UpdateAlert {
    /// What `UpdatesModel` does when the updater changes: nil = stay quiet, else the version to remember and post.
    public struct ToPost: Equatable, Sendable {
        public var version: String
        public var downloaded: Bool
    }

    public static func toPost(available: String?, ready: String?, lastNotified: String?, skipped: String?,
                              switchOn: Bool, notificationsOn: Bool) -> ToPost? {
        let version = pendingVersion(available: available, ready: ready)
        guard shouldNotify(version: version, lastNotified: lastNotified, skipped: skipped, switchOn: switchOn, notificationsOn: notificationsOn),
              let version else { return nil }
        return ToPost(version: version, downloaded: ready != nil)
    }
}

/// Editing a preset's setup in Settings › Models.
public enum ChatSetupEdit {
    /// "Plan first" only holds while something is delegated.
    public static func planFirst(_ value: Bool, code: String?, run: String?) -> Bool { value && (code != nil || run != nil) }
}

extension ConnectionsReport.Row {
    /// The value line: a healthy row says its word ("Reading chats"), any other says what is wrong.
    public func shownValue(okWord: String) -> String { level == .ok ? okWord : value }
    /// The detail under a row that is not healthy.
    public var shownDetail: String? { level != .ok ? detail : nil }
}
