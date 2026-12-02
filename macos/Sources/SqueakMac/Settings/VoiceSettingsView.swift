import SqueakMacCore
import SwiftUI

/// Settings › Phone calls: which extension Squeak rings when an agent is waiting on you. The PBX details live
/// where the call is placed (the Home Assistant add-on, or this Mac's config); only this one changes day to day.
struct VoiceSettingsPage: View {
    @Environment(AppModel.self) var app
    @Environment(VoiceModel.self) var voice
    @FocusState private var extensionFocused: Bool
    @FocusState var pinFocused: Bool

    var m: ChannelsModel { app.channels }
    var b: Bindable<VoiceModel> { Bindable(voice) }

    var body: some View {
        ScrollViewReader { proxy in
        Form {
            if let v = m.voice, v.isOn {
                Section {
                    LabeledContent {
                        HStack {
                            TextField("", text: b.typed, prompt: Text(v.defaultCallee ?? "101"))
                                .textFieldStyle(.roundedBorder).frame(width: 110)
                                .focused($extensionFocused)
                                .onSubmit(voice.save)
                            Button("Save", action: voice.save).disabled(!voice.changed(v) || m.voiceSaving)
                        }
                    } label: {
                        Text("Extension to ring")
                        Text("Your phone's extension in 3CX, like 101.")
                    }
                    .id("extension")
                    if let e = m.voiceError { Footnote(e) }
                } header: { Text("Phone calls") } footer: {
                    Footnote(voice.footnote(v))
                }
                if let on = v.enabled {
                    Section {
                        Toggle(isOn: Binding(get: { on }, set: { n in Task { await m.setVoiceEnabled(n) } })) {
                            Text("Phone calls")
                            Text(on ? "Squeak rings you when an agent is waiting." : "Off. Squeak places and answers no calls. Your setup is kept.")
                        }
                        .disabled(m.pauseBusy)
                    }
                }
                testSection(v)
                if v.pauseKnown { pauseSection(v) }
                if let hold = v.hold { holdSection(hold) }
                if let models = v.chatModels, !models.isEmpty { newChatSection(v.newChatModel, models: models) }
                if v.offerWaitingChat != nil { callFlowSection(v) }
                if let persona = v.persona { personaSection(persona) }
                if let natural = v.natural { naturalSection(natural) }
                if let favorites = v.favorites { quickSection(favorites, candidates: v.workspaces ?? []) }
                callsSection
                if m.gatewayAvailable { gatewaySection }
                if let state = v.pinState { pinSection(state).id("pin") }
                if let policy = v.policy { policySection(policy, state: v.pinState) }
            } else if m.voiceOutdated {
                Section { Footnote("Squeak on this Mac is older than phone calls. Update it, then come back.") } header: { Text("Phone calls") }
            } else {
                Section {
                    Footnote("Phone calls are not set up. Squeak can ring your phone through 3CX when an agent is waiting on you: see docs/voice.md.")
                } header: { Text("Phone calls") }
                if m.gatewayAvailable { gatewaySection }
            }
            Section { PhoneCallsSetupList() }
        }
        .settingsForm()
        .task {
            await m.refreshVoice()
            await m.refreshNaturalSetup()
            voice.loadFields()
            await openRequestedControl(proxy)
        }
        }
        .task(id: m.voice?.natural?.readiness?.isPreparing ?? false) {
            // While a voice is being made ready, read the state every 2 s; stop once it is.
            guard VoiceRules.pollsReadiness(isPreparing: m.voice?.natural?.readiness?.isPreparing) else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                if Task.isCancelled { return }
                await m.refreshVoice()
                if !VoiceRules.pollsReadiness(isPreparing: m.voice?.natural?.readiness?.isPreparing) { return }
            }
        }
        .onDisappear { voice.preview.stop(); m.stopWatchingNaturalSetup(); voice.beginVisit() }
        .onChange(of: m.voice?.natural) { _, _ in voice.preview.stop() }
        .sheet(isPresented: b.pairingGateway, onDismiss: { m.endGatewayPairing() }) { GatewayPairSheet().environment(app) }
        .sheet(isPresented: b.showingCalls) { CallsSheet().environment(app) }
    }

    private func openRequestedControl(_ proxy: ScrollViewProxy) async {
        guard let target = voice.takeTarget() else { return }
        guard let current = m.voice, current.isOn else { return }
        switch target {
        case .extensionToRing:
            await Task.yield()
            proxy.scrollTo("extension", anchor: .center)
            extensionFocused = true
        case .pin:
            guard let state = current.pinState else { return }
            if state == .none || state == .off { voice.open(.turnOn) }
            await Task.yield()
            proxy.scrollTo("pin", anchor: .center)
            if state == .none || state == .off { pinFocused = true }
        }
    }

    // MARK: Test call

    private func testSection(_ v: VoiceSettings) -> some View {
        let busy = VoiceRules.testBusy(placing: m.testPlacing, ringing: v.isRinging)
        let blocked = v.testBlockedReason
        return Section {
            LabeledContent {
                HStack(spacing: 8) {
                    if busy { ProgressView().controlSize(.small).accessibilityLabel("Calling") }
                    Button(busy ? "Calling…" : "Call me now") { Task { await m.testCall() } }
                        .disabled(busy || blocked != nil)
                }
            } label: {
                Text("Call me now")
                Text("Rings you with a made-up question. Nothing is sent to any chat.")
            }
            if let blocked { Footnote(blocked) }
            if let e = m.testError { Footnote(e) }
            else if let line = VoiceSettings.testLine(v.lastTest) { Footnote(line) }
        } header: { Text("Test call") }
    }

    // MARK: Pause

    private func pauseSection(_ v: VoiceSettings) -> some View {
        Section {
            LabeledContent {
                SqueakMenu("Pause calls") {
                    ForEach([VoicePauseChoice.oneHour, .fourHours, .tomorrow, .forever], id: \.self) { c in
                        Button(c.menuTitle) { Task { await m.setPause(c) } }
                    }
                    if PauseText.isPaused(v.pause) {
                        Divider()
                        Button(VoicePauseChoice.resume.menuTitle) { Task { await m.setPause(.resume) } }
                    }
                }
                .fixedSize().disabled(m.pauseBusy)
            } label: {
                Text("Pause calls")
                TimelineView(.periodic(from: .now, by: 30)) { ctx in
                    Text(PauseText.statusLine(v.pause, now: ctx.date))
                }
            }
        } footer: {
            Footnote("Cards still reach Telegram and the apps. A test call still rings.")
        }
    }

    // MARK: Quick workspaces

    private func quickSection(_ list: [FavoriteWorkspace], candidates: [WorkspaceChoice]) -> some View {
        Section {
            ForEach(list) { f in
                HStack(spacing: 10) {
                    SqueakPicker("Number", selection: Binding(get: { f.n }, set: { new in
                        if let next = QuickWorkspaces.renumbered(list, from: f.n, to: new) { Task { await m.setFavorites(next) } }
                    })) {
                        SqueakOptions(QuickWorkspaces.availableNumbers(for: f.n, in: list), id: \.self) { SqueakChoice(title: "\($0)", value: $0) }
                    }
                    .labelsHidden().fixedSize().accessibilityLabel("Keypad number")
                    SqueakPicker("Workspace", selection: Binding(get: { f.workspace }, set: { key in
                        let label = candidates.first { $0.key == key }?.label ?? key
                        let next = list.map { $0.n == f.n ? FavoriteWorkspace(n: f.n, workspace: key, label: label) : $0 }
                        Task { await m.setFavorites(next) }
                    })) {
                        SqueakOptions(candidates) { SqueakChoice(title: $0.label, value: $0.key) }
                        if !candidates.contains(where: { $0.key == f.workspace }) { SqueakChoice(title: f.label, value: f.workspace) }
                    }
                    .labelsHidden().accessibilityLabel("Workspace")
                    Button { Task { await m.setFavorites(list.filter { $0.n != f.n }) } } label: {
                        Image(systemName: "minus.circle")
                    }
                    .buttonStyle(.borderless).accessibilityLabel("Remove \(f.label)")
                }
                .disabled(m.pauseBusy)
            }
            if candidates.isEmpty {
                Footnote("No workspaces yet \u{2014} start a chat in Squeak.")
            }
            Button("Add workspace") {
                if let next = QuickWorkspaces.added(list, candidates: candidates) { Task { await m.setFavorites(next) } }
            }
            .disabled(m.pauseBusy || QuickWorkspaces.added(list, candidates: candidates) == nil)
            if let e = m.voiceError { Footnote(e) }
        } header: { Text("Quick workspaces") } footer: {
            Footnote("On a call, Squeak reads these first. Press the number to pick the workspace, then the chat.")
        }
    }

    // MARK: Natural voice

    private func holdSection(_ h: CallHold) -> some View {
        func edit(_ change: (inout CallHold) -> Void) {
            var next = h
            change(&next)
            Task { await m.setHold(next.clamped) }
        }
        return Section {
            Toggle(isOn: Binding(get: { h.holdAtMac }, set: { on in edit { $0.holdAtMac = on } })) {
                Text("Hold the call while I'm at the Mac")
                Text("Squeak waits instead of ringing while you are using this Mac.")
            }
            Stepper(value: Binding(get: { h.graceSeconds }, set: { v in edit { $0.graceSeconds = v } }),
                    in: CallHold.graceRange, step: CallHold.graceStep) {
                LabeledContent("Ring after", value: CallHold.span(seconds: h.graceSeconds))
            }
            Stepper(value: Binding(get: { h.awayAfterSeconds }, set: { v in edit { $0.awayAfterSeconds = v } }),
                    in: CallHold.awayRange, step: CallHold.awayStep) {
                LabeledContent("I've left the Mac after", value: CallHold.span(seconds: h.awayAfterSeconds) + " idle")
            }
            .disabled(!h.holdAtMac)
            Stepper(value: Binding(get: { h.sawItAwayAfterSeconds }, set: { v in edit { $0.sawItAwayAfterSeconds = v } }),
                    in: CallHold.sawItRange, step: CallHold.sawItStep) {
                LabeledContent("If I was at the Mac when it asked, wait", value: CallHold.span(seconds: h.sawItAwayAfterSeconds) + " idle")
            }
            .disabled(!h.holdAtMac)
            Stepper(value: Binding(get: { h.maxHoldMinutes }, set: { v in edit { $0.maxHoldMinutes = v } }),
                    in: CallHold.maxHoldRange, step: CallHold.maxHoldStep) {
                LabeledContent("Ring anyway after holding", value: CallHold.minutes(h.maxHoldMinutes))
            }
            .disabled(!h.holdAtMac)
            if let e = m.voiceError { Footnote(e) }
        } header: { Text("When to call") } footer: {
            Footnote("If you were at the Mac when the question came, you probably saw it, so Squeak waits the longer idle time before counting you as away. Questions you answer meanwhile never ring.")
        }
        .disabled(m.pauseBusy)
    }

    private func callFlowSection(_ v: VoiceSettings) -> some View {
        Section {
            if let on = v.offerWaitingChat {
                Toggle(isOn: Binding(get: { on }, set: { n in Task { await m.setCallFlow(offerWaitingChat: n) } })) {
                    Text("Offer the chat that's waiting on you first")
                    Text("A call starts with the chat that is waiting for you, instead of the workspaces.")
                }
            }
            if let e = m.voiceError { Footnote(e) }
        } header: { Text("Calling in") }
        .disabled(m.pauseBusy)
    }

    private func newChatSection(_ saved: CallNewChatModel?, models: [DaemonChatModel]) -> some View {
        let pick = saved?.resolved(in: models)
        let model = pick.flatMap { p in models.first { $0.id == p.id } }
        return Section {
            SqueakPicker("New chats from calls use", selection: Binding(
                get: { pick?.id ?? "" },
                set: { id in Task { await m.setNewChatModel(CallNewChatModel.choosing(id.isEmpty ? nil : id, in: models)) } })) {
                SqueakChoice(title: "Workspace's usual model", value: "")
                SqueakOptions(models) { SqueakChoice(title: $0.label, value: $0.id) }
            }
            if let pick, let model, !model.levels.isEmpty {
                SqueakPicker("Level", selection: Binding(
                    get: { pick.level ?? model.levels[0] },
                    set: { level in Task { await m.setNewChatModel(pick.with(level: level, in: models)) } })) {
                    SqueakOptions(model.levels, id: \.self) { SqueakChoice(title: DaemonChatModel.levelName($0), value: $0) }
                }
            }
            if let e = m.voiceError { Footnote(e) }
        } header: { Text("New chats") } footer: {
            Footnote("Say \"new chat\" on a call and Squeak starts one in the workspace you picked, with this model. It reads it back first and waits for your yes.")
        }
        .disabled(m.pauseBusy)
    }

    private func personaSection(_ saved: VoicePersona) -> some View {
        return Section {
            Picker("Character", selection: b.personaStyle) {
                ForEach(VoicePersona.Style.allCases) { Text($0.title).tag($0) }
            }
            .pickerStyle(.segmented)
            .onChange(of: voice.personaStyle) { _, style in
                voice.personaStyleChanged(to: style)
            }
            Footnote(voice.personaStyle.summary)
            if voice.personaStyle == .custom {
                TextField("", text: b.personaCustom,
                          prompt: Text("e.g. Dry and blunt. Skip small talk. Say \"yep\" and \"nope\"."), axis: .vertical)
                    .lineLimit(2...5)
                    .textFieldStyle(.roundedBorder)
                    .onChange(of: voice.personaCustom) { _, text in
                        voice.personaCustomChanged(to: text)
                    }
                Footnote("Squeak asks Claude once, on your Mac, to write waiting lines in this character when you save it.")
                HStack {
                    Text("\(voice.personaCustom.count)/\(VoicePersona.maxCustomLength)").font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    Button("Save") { voice.savePersona() }
                        .disabled(voice.personaSaveDisabled(saved: saved))
                }
            }
        } header: { Text("How it talks") } footer: {
            Footnote("Applies to the next call. It changes tone and wording only: what it can read or do on a call stays the same.")
        }
    }

    // MARK: Calls

    private var callsSection: some View {
        Section {
            HStack {
                Button("Call history & log") { voice.showingCalls = true }
                Spacer()
            }
        } header: { Text("History") } footer: {
            Footnote("Every call Squeak made, what happened, and what the gateway has been doing.")
        }
    }

    // MARK: Gateway

    private var gatewaySection: some View {
        Section {
            let g = m.gateway ?? GatewayView()
            if m.gatewayConnecting {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text("Paired. Connecting to the add-on…").frame(maxWidth: .infinity, alignment: .leading)
                }
            } else {
                TimelineView(.periodic(from: .now, by: 30)) { ctx in
                    Text(g.statusLine(now: ctx.date)).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if m.gatewayUpdating {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.small)
                    Text(GatewayText.updating).frame(maxWidth: .infinity, alignment: .leading)
                }
            } else if case .updated(let v) = m.gatewayUpdatePhase {
                Text(GatewayText.updated(v)).frame(maxWidth: .infinity, alignment: .leading)
            } else if m.gatewayUpdatePhase == .timedOut {
                Footnote(GatewayText.updateTimedOut)
            } else if let line = g.versionLine {
                Text(line)
                    .foregroundStyle(g.updateAvailable ? Color.primary : Color.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if m.gatewayCheckedNow, !m.gatewayUpdating {
                Text(GatewayText.checkedJustNow).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            }
            if let e = m.gatewayError, !voice.pairingGateway { Footnote(e) }
            HStack {
                Button(g.isPaired ? "Pair again" : "Add gateway") { voice.pairingGateway = true }.disabled(m.gatewayConnecting || m.gatewayUpdating)
                if g.updateAvailable {
                    Button("Update add-on") { Task { await m.updateGatewayAddon() } }
                        .disabled(m.gatewayBusy || m.gatewayUpdating || m.gatewayConnecting)
                }
                if g.isPaired, !m.gatewayCheckUnavailable {
                    Button { Task { await m.checkGatewayUpdate() } } label: {
                        HStack(spacing: 6) {
                            if m.gatewayChecking { ProgressView().controlSize(.small) }
                            Text(m.gatewayUpdatePhase == .timedOut ? "Check again" : "Check for updates")
                        }
                    }
                    .disabled(m.gatewayChecking || m.gatewayUpdating || m.gatewayConnecting)
                }
                Spacer()
            }
        } header: { Text("Phone-call gateway") } footer: {
            Footnote("The Home Assistant add-on that places the call. Pairing needs no keys or addresses: just a short code.")
        }
    }
}
