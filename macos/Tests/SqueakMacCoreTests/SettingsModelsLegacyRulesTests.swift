import Foundation
import Testing
@testable import SqueakMacCore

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

    @Test func theUpdateCardHighlightIsRecentForTwoSeconds() {
        let now = Date()
        #expect(LegacySettingsRules.highlightIsRecent(last: now.addingTimeInterval(-1.9), now: now))
        #expect(!LegacySettingsRules.highlightIsRecent(last: now.addingTimeInterval(-2), now: now))
        #expect(!LegacySettingsRules.highlightIsRecent(last: .distantPast, now: now))
    }

    @Test func theSidebarSearchFiltersByTitleSubtitleAndAliases() {
        let all = LegacySettingsRules.filteredGroups(shown: [], query: "")
        #expect(!all.flatMap(\.sections).contains(.telegram))
        #expect(all.flatMap(\.sections).contains(.general))
        let phone = LegacySettingsRules.filteredGroups(shown: [.voice], query: "ring")
        #expect(phone.flatMap(\.sections) == [.voice])
        #expect(LegacySettingsRules.filteredGroups(shown: [], query: "zzzz").isEmpty)
        #expect(LegacySettingsRules.filteredGroups(shown: SettingsSection.allCases, query: "  CHANNEL bot ").flatMap(\.sections) == [.telegram, .cliq])
    }

    @Test func theQuickMessageFootnoteFollowsTheShortcutAndPermission() {
        let f = LegacySettingsRules.hotKeyFootnote
        #expect(f("boom", true, QuickShortcut.doubleOption) == "error:boom")
        #expect(f(nil, true, QuickShortcut.doubleOption) == "inputMonitoring")
        #expect(f(nil, false, QuickShortcut.controlShiftSpace) == "combo")
        #expect(f(nil, false, QuickShortcut.optionSpace) == "combo")
        #expect(f(nil, false, QuickShortcut.doubleOption) == "double:Option")
        #expect(f(nil, false, nil) == "double:Control")
    }

    @Test func planFirstNeedsADelegate() {
        #expect(!LegacySettingsRules.planFirst(true, code: nil, run: nil))
        #expect(LegacySettingsRules.planFirst(true, code: "a", run: nil))
        #expect(LegacySettingsRules.planFirst(true, code: nil, run: "b"))
        #expect(!LegacySettingsRules.planFirst(false, code: "a", run: "b"))
    }

    @Test func aConnectionsRowShowsItsWordOnlyWhenOk() {
        let ok = ConnectionsReport.Row(title: "t", value: "Connected", level: .ok, detail: "d")
        let bad = ConnectionsReport.Row(title: "t", value: "Down", level: .problem, detail: "Not answering")
        #expect(LegacySettingsRules.shownValue(ok, okWord: "Reading chats") == "Reading chats")
        #expect(LegacySettingsRules.shownValue(bad, okWord: "Reading chats") == "Down")
        #expect(LegacySettingsRules.shownDetail(ok) == nil)
        #expect(LegacySettingsRules.shownDetail(bad) == "Not answering")
    }

    @Test func thePhoneCallsFootnoteNamesWhoRingsAndWhoPlaces() {
        #expect(LegacySettingsRules.footnote(callee: "102", defaultCallee: "101", mode: "gateway")
            == "Squeak rings 102. The Home Assistant add-on places the call. Only an extension is accepted here, never an outside number.")
        #expect(LegacySettingsRules.footnote(callee: nil, defaultCallee: "101", mode: "off").contains("Squeak rings 101. This Mac places the call."))
        #expect(LegacySettingsRules.footnote(callee: nil, defaultCallee: nil, mode: "off").hasPrefix("No extension is set yet"))
    }

    @Test func loosenedPolicyAndGuards() {
        let ask = PinPolicy(), skipOut = PinPolicy(outgoing: .skip, incoming: .ask), skipIn = PinPolicy(outgoing: .ask, incoming: .skip)
        #expect(LegacySettingsRules.isLoosening(next: skipOut, current: ask))
        #expect(LegacySettingsRules.isLoosening(next: skipIn, current: ask))
        #expect(!LegacySettingsRules.isLoosening(next: ask, current: skipOut))
        #expect(!LegacySettingsRules.isLoosening(next: skipOut, current: skipOut))
        #expect(LegacySettingsRules.mayChangePolicy(pinState: .set, policy: ask, current: ask, pinBusy: false, ownerChecking: false))
        #expect(!LegacySettingsRules.mayChangePolicy(pinState: .off, policy: ask, current: ask, pinBusy: false, ownerChecking: false))
        #expect(!LegacySettingsRules.mayChangePolicy(pinState: .set, policy: skipOut, current: ask, pinBusy: false, ownerChecking: false))
        #expect(!LegacySettingsRules.mayChangePolicy(pinState: .set, policy: ask, current: ask, pinBusy: true, ownerChecking: false))
        #expect(!LegacySettingsRules.mayChangePolicy(pinState: .set, policy: ask, current: ask, pinBusy: false, ownerChecking: true))
        #expect(!LegacySettingsRules.mayChangePolicy(pinState: nil, policy: nil, current: ask, pinBusy: false, ownerChecking: false))
    }

    @Test func aPinActionClosesTheFormOnlyWhenItWorked() {
        #expect(LegacySettingsRules.afterRun(ok: true, pinError: nil) == "close")
        #expect(LegacySettingsRules.afterRun(ok: false, pinError: nil) == "clearCurrent")
        #expect(LegacySettingsRules.afterRun(ok: false, pinError: "Wrong PIN") == "clearCurrent")
        #expect(LegacySettingsRules.afterRun(ok: false, pinError: "The phone did not answer") == "keep")
    }

    @Test func thePinSectionRows() {
        let forms: [String?] = [nil, "change", "turnOff", "turnOn", "forgot", "forgotNew"]
        #expect(forms.map { LegacySettingsRules.setButtonsShown(form: $0) } == [true, true, true, false, false, false])
        #expect(forms.map { LegacySettingsRules.forgotRow(state: .set, form: $0) } == ["link", "none", "none", "link", "link", "forgotNew"])
        #expect(LegacySettingsRules.forgotRow(state: .off, form: nil) == "none")
        #expect(LegacySettingsRules.forgotRow(state: .unknown, form: "forgotNew") == "forgotNew")
        let skip = PinPolicy(outgoing: .skip, incoming: .ask)
        #expect(LegacySettingsRules.policyLooseningNote(state: .off, policy: PinPolicy()))
        #expect(LegacySettingsRules.policyLooseningNote(state: .set, policy: skip))
        #expect(LegacySettingsRules.policyLooseningNote(state: PinState.none, policy: skip))
        #expect(!LegacySettingsRules.policyLooseningNote(state: .set, policy: PinPolicy()))
        #expect(!LegacySettingsRules.policyLooseningNote(state: nil, policy: skip))
    }

    @Test func thePersonaSaveAndCapRules() {
        let terse = VoicePersona(style: .terse), custom = VoicePersona(style: .custom, custom: "Dry")
        #expect(LegacySettingsRules.personaSaveDisabled(style: .custom, custom: "  ", saved: terse, busy: false))
        #expect(!LegacySettingsRules.personaSaveDisabled(style: .custom, custom: "Dry", saved: terse, busy: false))
        #expect(LegacySettingsRules.personaSaveDisabled(style: .custom, custom: " Dry ", saved: custom, busy: false))
        #expect(LegacySettingsRules.personaSaveDisabled(style: .custom, custom: "Blunt", saved: custom, busy: true))
        let long = String(repeating: "a", count: 301)
        #expect(LegacySettingsRules.capCustom(long).count == 300)
        #expect(LegacySettingsRules.capCustom("short") == "short")
    }

    @Test func enginesSplitIntoInstalledThenMoreAndRowsKnowTheirState() {
        let a = NaturalEngine(id: "a", installed: true), b = NaturalEngine(id: "b"), c = NaturalEngine(id: "c", installed: true)
        let g = LegacySettingsRules.engineGroups([a, b, c])
        #expect(g.installed.map(\.id) == ["a", "c"] && g.more.map(\.id) == ["b"])
        let running = NaturalSetupStatus(state: .running, engine: "b"), failed = NaturalSetupStatus(state: .failed, engine: "b")
        #expect(LegacySettingsRules.engineRow(engine: b, current: "a", setup: running) == (false, true, false))
        #expect(LegacySettingsRules.engineRow(engine: b, current: "a", setup: failed) == (false, false, true))
        #expect(LegacySettingsRules.engineRow(engine: a, current: "a", setup: running) == (true, false, false))
        #expect(LegacySettingsRules.engineRow(engine: a, current: "a", setup: nil) == (true, false, false))
        #expect(LegacySettingsRules.pollsReadiness(isPreparing: true))
        #expect(!LegacySettingsRules.pollsReadiness(isPreparing: false) && !LegacySettingsRules.pollsReadiness(isPreparing: nil))
        #expect(LegacySettingsRules.testBusy(placing: true, ringing: false) && LegacySettingsRules.testBusy(placing: false, ringing: true) && !LegacySettingsRules.testBusy(placing: false, ringing: false))
        #expect(LegacySettingsRules.selectedCallID(ids: ["x", "y"], selected: "y") == "y")
        #expect(LegacySettingsRules.selectedCallID(ids: ["x", "y"], selected: "gone") == "x")
        #expect(LegacySettingsRules.selectedCallID(ids: [], selected: "y") == nil)
    }
}

@Suite struct SettingsModelsMovedRulesTests {
    @Test func theDefaultsAndKeysMatchThePinnedOnes() {
        let keys = [SettingsDefaults.hotKey, SettingsDefaults.notifications, SettingsDefaults.notificationNames,
                    SettingsDefaults.updateAlerts, SettingsDefaults.onboardingDone, SettingsDefaults.updateNotifiedVersion, SettingsDefaults.launchOffered]
        #expect(keys == LegacySettingsRules.keys)
        for stored in [nil, true, false] as [Bool?] {
            #expect(SettingsDefaults.notificationsEnabled(stored: stored) == LegacySettingsRules.notificationsEnabled(stored: stored))
            #expect(SettingsDefaults.updateAlertsEnabled(stored: stored) == LegacySettingsRules.updateAlertsEnabled(stored: stored))
        }
    }

    @Test func theUpdateDecisionMatches() {
        let versions: [String?] = [nil, "", "2.1", "2.2"]
        for a in versions { for r in versions { for last in versions { for skipped in versions {
            for on in [false, true] { for notes in [false, true] {
                let old = LegacySettingsRules.updateToPost(available: a, ready: r, lastNotified: last, skipped: skipped, switchOn: on, notificationsOn: notes)
                let new = UpdateAlert.toPost(available: a, ready: r, lastNotified: last, skipped: skipped, switchOn: on, notificationsOn: notes)
                #expect(old?.version == new?.version && old?.downloaded == new?.downloaded && (old == nil) == (new == nil))
            } }
        } } } }
    }

    @Test func theHighlightWindowMatches() {
        let now = Date()
        for s in [-0.5, -1.99, -2.0, -2.01, -60, 5] as [TimeInterval] {
            #expect(UpdateHighlight.isRecent(last: now.addingTimeInterval(s), now: now) == LegacySettingsRules.highlightIsRecent(last: now.addingTimeInterval(s), now: now))
        }
    }

    @Test func theMovedTextsAndSearchMatch() {
        for s in SettingsSection.allCases {
            #expect(s.subtitle == LegacySettingsRules.legacySubtitle(s))
            #expect(s.searchAliases == LegacySettingsRules.legacyAliases(s))
        }
        let shown: [[SettingsSection]] = [[], [.voice], [.telegram, .cliq], SettingsSection.allCases]
        let queries = ["", "  ", "ring", "channel bot", "CHANNEL", "zzzz", "sign in", "general shortcut", "update", "pond"]
        for s in shown { for q in queries {
            let old = LegacySettingsRules.filteredGroups(shown: s, query: q), new = SettingsSearch.groups(shown: s, query: q)
            #expect(old.map(\.group) == new.map(\.group) && old.map(\.sections) == new.map(\.sections))
        } }
    }

    @Test func theHotKeyFootnoteMatches() {
        let ids: [String?] = [nil, QuickShortcut.controlShiftSpace, QuickShortcut.optionSpace, QuickShortcut.doubleOption, "other"]
        for id in ids { for needs in [false, true] { for error in [nil, "boom"] as [String?] {
            let old = LegacySettingsRules.hotKeyFootnote(registrationError: error, needsInputMonitoring: needs, hotKeyID: id)
            switch HotKeyFootnote.choose(registrationError: error, needsInputMonitoring: needs, hotKeyID: id) {
            case .error(let e): #expect(old == "error:\(e)")
            case .needsInputMonitoring: #expect(old == "inputMonitoring")
            case .combination: #expect(old == "combo")
            case .doubleTap(let key): #expect(old == "double:\(key)")
            }
        } } }
        #expect(HotKeyFootnote.doubleTap(key: "Option").text == "Tap Option twice, quickly and on its own, from any app. Holding Option to use it with another key never counts.")
    }

    @Test func thePlanFirstAndConnectionsRulesMatch() {
        for v in [false, true] { for code in [nil, "a"] as [String?] { for run in [nil, "b"] as [String?] {
            #expect(ChatSetupEdit.planFirst(v, code: code, run: run) == LegacySettingsRules.planFirst(v, code: code, run: run))
        } } }
        for level in [ConnectionsReport.Level.ok, .warning, .problem, .neutral] { for detail in [nil, "why"] as [String?] {
            let row = ConnectionsReport.Row(title: "t", value: "v", level: level, detail: detail)
            #expect(row.shownValue(okWord: "ok") == LegacySettingsRules.shownValue(row, okWord: "ok"))
            #expect(row.shownDetail == LegacySettingsRules.shownDetail(row))
        } }
    }

    @Test func theVoiceRulesMatch() {
        for callee in [nil, "102"] as [String?] { for def in [nil, "101"] as [String?] { for mode in ["gateway", "off", "local"] {
            #expect(VoiceRules.footnote(callee: callee, defaultCallee: def, mode: mode) == LegacySettingsRules.footnote(callee: callee, defaultCallee: def, mode: mode))
        } } }
        let choices = PinPolicyChoice.allCases
        let policies = choices.flatMap { o in choices.map { PinPolicy(outgoing: o, incoming: $0) } }
        let states: [PinState?] = [nil, .set, .off, PinState.none, .unknown]
        for a in policies { for b in policies {
            #expect(VoiceRules.isLoosening(next: a, current: b) == LegacySettingsRules.isLoosening(next: a, current: b))
            for s in states { for busy in [false, true] { for checking in [false, true] {
                #expect(VoiceRules.mayChangePolicy(pinState: s, policy: a, current: b, pinBusy: busy, ownerChecking: checking)
                    == LegacySettingsRules.mayChangePolicy(pinState: s, policy: a, current: b, pinBusy: busy, ownerChecking: checking))
            } } }
        }
            for s in states { #expect(VoiceRules.showsLooseningNote(state: s, policy: a) == LegacySettingsRules.policyLooseningNote(state: s, policy: a)) }
        }
        for ok in [false, true] { for err in [nil, "Wrong", "The phone did not answer"] as [String?] {
            let tag: String
            switch VoiceRules.afterRun(ok: ok, pinError: err) { case .closeAndWipe: tag = "close"; case .clearCurrent: tag = "clearCurrent"; case .keep: tag = "keep" }
            #expect(tag == LegacySettingsRules.afterRun(ok: ok, pinError: err))
        } }
        let forms: [VoicePinForm?] = [nil, .change, .turnOff, .turnOn, .forgot, .forgotNew]
        func tag(_ f: VoicePinForm?) -> String? { f.map { "\($0)" } }
        for f in forms {
            #expect(VoiceRules.setButtonsShown(form: f) == LegacySettingsRules.setButtonsShown(form: tag(f)))
            for s in [PinState.set, .off, .none, .unknown] {
                let t: String
                switch VoiceRules.forgotRow(state: s, form: f) { case .none: t = "none"; case .link: t = "link"; case .newPin: t = "forgotNew" }
                #expect(t == LegacySettingsRules.forgotRow(state: s, form: tag(f)))
            }
        }
    }

    @Test func thePersonaEngineAndCallRulesMatch() {
        let saved = [VoicePersona(style: .terse), VoicePersona(style: .custom, custom: "Dry")]
        for style in VoicePersona.Style.allCases { for custom in ["", "  ", "Dry", " Dry ", "Blunt"] { for s in saved { for busy in [false, true] {
            #expect(VoiceRules.personaSaveDisabled(style: style, custom: custom, saved: s, busy: busy) == LegacySettingsRules.personaSaveDisabled(style: style, custom: custom, saved: s, busy: busy))
        } } } }
        for text in ["", "short", String(repeating: "a", count: 300), String(repeating: "a", count: 301)] {
            #expect(VoiceRules.cappedCustom(text) == LegacySettingsRules.capCustom(text))
        }
        let engines = [NaturalEngine(id: "a", installed: true), NaturalEngine(id: "b"), NaturalEngine(id: "c", installed: true)]
        #expect(VoiceRules.engineGroups(engines).installed == LegacySettingsRules.engineGroups(engines).installed)
        #expect(VoiceRules.engineGroups(engines).more == LegacySettingsRules.engineGroups(engines).more)
        let setups: [NaturalSetupStatus?] = [nil, NaturalSetupStatus(state: .running, engine: "b"), NaturalSetupStatus(state: .failed, engine: "b"),
                                              NaturalSetupStatus(state: .running), NaturalSetupStatus(state: .idle)]
        for e in engines { for cur in ["a", "b"] { for s in setups {
            let old = LegacySettingsRules.engineRow(engine: e, current: cur, setup: s), new = VoiceRules.engineRow(engine: e, current: cur, setup: s)
            #expect(old.inUse == new.inUse && old.installing == new.installing && old.failed == new.failed)
        } } }
        for p in [true, false, nil] as [Bool?] { #expect(VoiceRules.pollsReadiness(isPreparing: p) == LegacySettingsRules.pollsReadiness(isPreparing: p)) }
        for a in [false, true] { for b in [false, true] { #expect(VoiceRules.testBusy(placing: a, ringing: b) == LegacySettingsRules.testBusy(placing: a, ringing: b)) } }
        for ids in [[], ["x"], ["x", "y"]] as [[String]] { for sel in [nil, "x", "y", "gone"] as [String?] {
            #expect(VoiceRules.selectedCallID(ids: ids, selected: sel) == LegacySettingsRules.selectedCallID(ids: ids, selected: sel))
        } }
    }
}
