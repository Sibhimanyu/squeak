import Foundation
import Testing
@testable import SqueakMacCore

@Suite struct SettingsSectionTests {
    @Test func everySectionIsInExactlyOneGroup() {
        let grouped = SettingsSection.groups().flatMap { $0 }
        let expected = SettingsSection.allCases
        #expect(grouped.count == expected.count)
        #expect(Set(grouped) == Set(expected))
    }

    @Test func extensionsOverviewIsAlwaysThereAndOldLinksLandOnIt() {
        #expect(SettingsSection.groups().flatMap { $0 }.contains(.addons))
        for link in ["addons", "add-ons", "addon", "integrations", "extensions", "Extensions"] {
            #expect(SettingsSection(link: link) == .addons)
        }
        #expect(SettingsSection(link: "telegram") == .telegram)
        #expect(SettingsSection(link: "cliq") == .cliq)
        #expect(SettingsSection(link: "calls") == .voice)
        #expect(SettingsSection(link: "conductor") == .hostLink)
        #expect(SettingsSection(link: "rasanai") == .rasanai)
    }

    @Test func linksLandOnTheirSection() {
        #expect(SettingsSection(link: "iphone") == .iphone)
        #expect(SettingsSection(link: " About ") == .about)
        #expect(SettingsSection(link: "connections") == .connections)
        #expect(SettingsSection(link: "zoho") == .cliq)
    }

    @Test func unknownOrMissingLinksAreNil() {
        #expect(SettingsSection(link: nil) == nil)
        #expect(SettingsSection(link: "") == nil)
        #expect(SettingsSection(link: "billing") == nil)
    }
}

/// 05.19 characterisation: the Settings, Updates and Voice rules the app target followed inline (`AppModel`,
/// `SettingsView`, `VoiceSettingsView`; tests cannot import the app), pinned as pure functions exactly as they were
/// written there, before any of it moves. `SettingsModelsMovedRulesTests` holds the moved Core code to these.
enum LegacySettingsRules {
    // MARK: Preferences (AppModel init, `MARK: Settings`)
    static let keys = ["hotKey", "notifications", "notificationNames", "updateAlerts", "onboardingDone", "updateNotifiedVersion", "launchOffered"]
    static func notificationsEnabled(stored: Bool?) -> Bool { stored ?? true }
    static func updateAlertsEnabled(stored: Bool?) -> Bool { stored ?? true }

    // MARK: Update alert (AppModel.updateStateChanged)
    /// What `updateStateChanged` does after its capture/demo guard: nil = return, else (version to remember, downloaded).
    static func updateToPost(available: String?, ready: String?, lastNotified: String?, skipped: String?,
                             switchOn: Bool, notificationsOn: Bool) -> (version: String, downloaded: Bool)? {
        let downloaded = ready != nil
        let version = UpdateAlert.pendingVersion(available: available, ready: ready)
        guard UpdateAlert.shouldNotify(version: version, lastNotified: lastNotified, skipped: skipped, switchOn: switchOn, notificationsOn: notificationsOn),
              let version else { return nil }
        return (version, downloaded)
    }
    /// About's "Settings opened on this page by Check for updates": the card is what they came for.
    static func highlightIsRecent(last: Date, now: Date) -> Bool { now.timeIntervalSince(last) < 2 }

    // MARK: Settings sidebar (SettingsSidebar.filteredGroups)
    static func filteredGroups(shown: [SettingsSection], query: String) -> [(group: SettingsSection.Group, sections: [SettingsSection])] {
        let terms = query.split(whereSeparator: \.isWhitespace).map(String.init)
        let groups = SettingsSection.titledGroups.map { group in
            (group, group == .extensions ? group.sections.filter { shown.contains($0) } : group.sections)
        }
        guard !terms.isEmpty else { return groups.filter { !$0.1.isEmpty } }
        return groups.compactMap { group, sections in
            let matches = sections.filter { section in
                let haystack = ([section.title, legacySubtitle(section)] + legacyAliases(section)).joined(separator: " ").localizedLowercase
                return terms.allSatisfy { haystack.contains($0.localizedLowercase) }
            }
            return matches.isEmpty ? nil : (group, matches)
        }
    }
    static func legacySubtitle(_ s: SettingsSection) -> String {
        switch s {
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
    static func legacyAliases(_ s: SettingsSection) -> [String] {
        switch s {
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

    // MARK: General (the Quick message footnote), as a tag
    static func hotKeyFootnote(registrationError: String?, needsInputMonitoring: Bool, hotKeyID: String?) -> String {
        if let error = registrationError { return "error:\(error)" }
        if needsInputMonitoring { return "inputMonitoring" }
        if hotKeyID == QuickShortcut.controlShiftSpace || hotKeyID == QuickShortcut.optionSpace { return "combo" }
        return "double:" + (hotKeyID == QuickShortcut.doubleOption ? "Option" : "Control")
    }

    // MARK: Models (updateSetup's Plan first)
    static func planFirst(_ value: Bool, code: String?, run: String?) -> Bool { value && (code != nil || run != nil) }

    // MARK: Connections rows
    static func shownValue(_ r: ConnectionsReport.Row, okWord: String) -> String { r.level == .ok ? okWord : r.value }
    static func shownDetail(_ r: ConnectionsReport.Row) -> String? { if let d = r.detail, r.level != .ok { return d } else { return nil } }

    // MARK: Phone calls page (VoiceSettingsPage)
    static func footnote(callee: String?, defaultCallee: String?, mode: String) -> String {
        let how = mode == "gateway" ? "The Home Assistant add-on places the call." : "This Mac places the call."
        let who = callee ?? defaultCallee
        let ringing = who.map { "Squeak rings \($0)." } ?? "No extension is set yet, so no call can be placed."
        return "\(ringing) \(how) Only an extension is accepted here, never an outside number."
    }
    static func testBusy(placing: Bool, ringing: Bool) -> Bool { placing || ringing }
    static func isLoosening(next: PinPolicy, current: PinPolicy) -> Bool {
        (next.outgoing == .skip && current.outgoing != .skip) || (next.incoming == .skip && current.incoming != .skip)
    }
    /// `setPolicy`'s opening guard (the part that reads state).
    static func mayChangePolicy(pinState: PinState?, policy: PinPolicy?, current: PinPolicy, pinBusy: Bool, ownerChecking: Bool) -> Bool {
        pinState == .set && policy == current && !pinBusy && !ownerChecking
    }
    /// `run(_:)` after the action: "close" (wipe, form gone), "clearCurrent", or "keep".
    static func afterRun(ok: Bool, pinError: String?) -> String {
        if ok { return "close" }
        if pinError == nil || pinError?.contains("did not answer") == false { return "clearCurrent" }
        return "keep"
    }
    /// pinSection: the Change/Turn off row under `.set` (form nil, change or turnOff).
    static func setButtonsShown(form: String?) -> Bool { form == nil || form == "change" || form == "turnOff" }
    /// pinSection's tail for `.set`/`.unknown`: "forgotNew", "link" or "none".
    static func forgotRow(state: PinState, form: String?) -> String {
        guard state == .set || state == .unknown else { return "none" }
        if form == "forgotNew" { return "forgotNew" }
        if form != "change" && form != "turnOff" { return "link" }
        return "none"
    }
    static func policyLooseningNote(state: PinState?, policy: PinPolicy) -> Bool {
        state == .off || ((state == .set || state == PinState.none) && policy.outgoing == .skip)
    }
    static func personaSaveDisabled(style: VoicePersona.Style, custom: String, saved: VoicePersona, busy: Bool) -> Bool {
        let draft = VoicePersona(style: style, custom: custom)
        return !draft.isSavable || busy || (saved.style == .custom && saved.custom == VoicePersona.cleaned(custom))
    }
    static func capCustom(_ text: String) -> String {
        text.count > VoicePersona.maxCustomLength ? String(text.prefix(VoicePersona.maxCustomLength)) : text
    }
    static func engineGroups(_ engines: [NaturalEngine]) -> (installed: [NaturalEngine], more: [NaturalEngine]) {
        (engines.filter(\.installed), engines.filter { !$0.installed })
    }
    static func engineRow(engine: NaturalEngine, current: String, setup: NaturalSetupStatus?) -> (inUse: Bool, installing: Bool, failed: Bool) {
        (engine.id == current,
         setup?.isRunning == true && setup?.concerns(engine.id) == true,
         setup?.state == .failed && setup?.concerns(engine.id) == true)
    }
    static func pollsReadiness(isPreparing: Bool?) -> Bool { isPreparing == true }
    static func selectedCallID(ids: [String], selected: String?) -> String? {
        guard !ids.isEmpty else { return nil }
        return ids.first { $0 == selected } ?? ids.first
    }
}

@Suite struct SettingsModelsLegacyRulesTests {
    @Test func theStoredDefaultsAreOnWhenNothingIsStored() {
        #expect(LegacySettingsRules.notificationsEnabled(stored: nil))
        #expect(!LegacySettingsRules.notificationsEnabled(stored: false))
        #expect(LegacySettingsRules.updateAlertsEnabled(stored: nil))
        #expect(!LegacySettingsRules.updateAlertsEnabled(stored: false))
        #expect(LegacySettingsRules.keys.count == 7)
    }

    @Test func anUpdateIsToldOncePerVersion() {
        let post = LegacySettingsRules.updateToPost
        #expect(post("2.1", nil, nil, nil, true, true)?.version == "2.1")
        #expect(post("2.1", nil, nil, nil, true, true)?.downloaded == false)
        #expect(post("2.1", "2.2", nil, nil, true, true)?.version == "2.2")
        #expect(post("2.1", "2.2", nil, nil, true, true)?.downloaded == true)
        #expect(post("2.1", nil, "2.1", nil, true, true) == nil)
        #expect(post("2.1", nil, nil, "2.1", true, true) == nil)
        #expect(post("2.1", nil, nil, nil, false, true) == nil)
        #expect(post("2.1", nil, nil, nil, true, false) == nil)
        #expect(post(nil, nil, nil, nil, true, true) == nil)
    }

}

@Suite struct SettingsModelsMovedRulesTests {
}
