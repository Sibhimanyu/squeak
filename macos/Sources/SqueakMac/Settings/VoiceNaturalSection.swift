import SqueakMacCore
import SwiftUI

/// Settings › Phone calls › Voice: the speech engines, their voices, the sample player and the install.
extension VoiceSettingsPage {
    @ViewBuilder func naturalSection(_ n: NaturalVoice) -> some View {
        if n.hasEngines { enginesSection(n) } else { kokoroOnlySection(n) }
    }

    // The daemon sent `natural.engines`: a list to choose from, with each engine's own voices and emotion.
    private func enginesSection(_ n: NaturalVoice) -> some View {
        let selected = n.currentEngineID
        let anyRunning = m.naturalSetup?.isRunning == true
        return Section {
            if n.installed {
                Toggle(isOn: Binding(get: { n.enabled }, set: { on in voice.preview.stop(); Task { await m.setNatural(enabled: on) } })) {
                    Text("Speak with this Mac's voice")
                    Text("A realistic voice made on this Mac, played in the call.")
                }
                .disabled(m.pauseBusy)
            }
            let groups = VoiceRules.engineGroups(n.engines)
            if !groups.installed.isEmpty {
                Text("Installed models").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                ForEach(groups.installed) { engine in
                    engineRow(engine, n: n, anyRunning: anyRunning)
                }
            }
            if !groups.more.isEmpty {
                Text("More models").font(.callout.weight(.semibold)).foregroundStyle(.secondary)
                ForEach(groups.more) { engine in
                    engineRow(engine, n: n, anyRunning: anyRunning)
                }
            }
            if let engine = n.engine(selected), engine.installed {
                let options = n.voiceOptions(for: selected)
                let current = n.voice(for: selected) ?? ""
                if !options.isEmpty {
                    SqueakPicker("Voice", selection: Binding(get: { current }, set: { id in
                        voice.preview.stop()
                        Task { await m.setNatural(voice: id) }
                    })) {
                        SqueakOptions(options) { SqueakChoice(title: $0.label, value: $0.id) }
                        if !options.contains(where: { $0.id == current }) { SqueakChoice(title: current, value: current) }
                    }
                    .disabled(m.pauseBusy)
                }
                if engine.emotion {
                    Picker("Emotion", selection: Binding(get: { n.emotionLevel }, set: { level in
                        voice.preview.stop(); Task { await m.setNatural(emotion: level) }
                    })) {
                        ForEach(NaturalEmotion.allCases) { Text($0.title).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .disabled(m.pauseBusy)
                } else {
                    Footnote(NaturalVoice.noEmotionSentence)
                }
                if let speed = n.speedStep {
                    Picker("Speed", selection: Binding(get: { speed }, set: { pick in
                        voice.preview.stop(); Task { await m.setNatural(speed: pick) }
                    })) {
                        ForEach(NaturalSpeed.steps, id: \.self) { Text(NaturalSpeed.title($0)).tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .disabled(m.pauseBusy)
                    .accessibilityLabel("Speaking speed")
                }
                HStack(spacing: 8) {
                    Button {
                        if voice.preview.active { voice.preview.stop() }
                        else { voice.preview.play(voice: current, engine: selected, client: m.client) }
                    } label: {
                        Label(voice.preview.active ? "Stop sample" : "Play sample", systemImage: voice.preview.active ? "stop.fill" : "play.fill")
                    }
                    .disabled(current.isEmpty || (m.pauseBusy && !voice.preview.active))
                    .accessibilityLabel(voice.preview.active ? "Stop voice sample" : "Play sample of \(engine.label)")
                    .help("Hear this voice on your Mac without placing a call.")
                    if voice.preview.loading {
                        ProgressView().controlSize(.small).accessibilityLabel("Making voice sample")
                        Text("Making sample…").foregroundStyle(.secondary)
                    } else if voice.preview.playing {
                        Text("Playing on this Mac").foregroundStyle(.secondary)
                    }
                }
                if let error = voice.preview.error {
                    Footnote(error)
                    ReportProblemButton(problem: error, place: "Settings › Voice › Sample")
                }
            }
            readinessLine(n)
            if let error = m.voiceError { Footnote(error) }
            if let note = m.naturalSetupNote { Footnote(note) }
            if let setup = m.naturalSetup, setup.state == .failed {
                Label(setup.failureLine, systemImage: "exclamationmark.triangle")
                    .font(.callout).foregroundStyle(Theme.negative)
                    .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                ReportProblemButton(problem: setup.failureLine, place: "Settings › Voice › Realistic voice")
            }
        } header: { Text("Voice") } footer: {
            Footnote("Samples play on this Mac without placing a call. The words never leave it. If speech fails during a call, the plain voice speaks and the call still goes.")
        }
    }

    private func engineRow(_ engine: NaturalEngine, n: NaturalVoice, anyRunning: Bool) -> some View {
        let setup = m.naturalSetup
        let row = VoiceRules.engineRow(engine: engine, current: n.currentEngineID, setup: setup)
        let (inUse, installing, failed) = (row.inUse, row.installing, row.failed)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .center, spacing: 10) {
                if engine.installed {
                    Button {
                        guard !inUse else { return }
                        voice.preview.stop()
                        Task { await m.setNatural(engine: engine.id) }
                    } label: {
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Image(systemName: inUse ? "largecircle.fill.circle" : "circle")
                                .foregroundStyle(inUse ? Theme.duck : .secondary)
                            engineDescription(engine)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain)
                    .disabled(m.pauseBusy)
                    .accessibilityAddTraits(inUse ? .isSelected : [])
                } else {
                    engineDescription(engine)
                }
                Spacer(minLength: 8)
                if installing {
                    EmptyView()
                } else if !engine.installed {
                    Button(failed ? "Retry" : "Set up") { Task { await m.startNaturalSetup(engine: engine.id) } }
                        .disabled(anyRunning)
                } else if inUse {
                    Text("In use").font(.callout).foregroundStyle(.secondary)
                } else {
                    Button("Remove", role: .destructive) { Task { await m.removeNaturalEngine(engine.id) } }
                        .disabled(m.pauseBusy || anyRunning)
                }
            }
            if installing, let setup {
                if let fraction = setup.fraction { ProgressView(value: fraction) } else { ProgressView().controlSize(.small) }
                Text(setup.progressLine).font(.callout).foregroundStyle(.secondary)
                Text("You can close Settings: it keeps going. Your current voice stays in use until you choose another.")
                    .font(.callout).foregroundStyle(.secondary)
            }
        }
        .accessibilityElement(children: .contain)
    }

    private func engineDescription(_ engine: NaturalEngine) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(engine.label)
            Text([engine.summary, engine.size, engine.licence].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.callout).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    /// One line about whether the changed voice is ready for calls (the words live in `VoiceReadiness`).
    @ViewBuilder private func readinessLine(_ n: NaturalVoice) -> some View {
        if let r = n.readiness {
            TimelineView(.periodic(from: .now, by: 5)) { context in
                if let line = r.line(now: context.date) {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            switch line.kind {
                            case .preparing: ProgressView().controlSize(.small).accessibilityHidden(true)
                            case .ready: Image(systemName: "checkmark.circle.fill").foregroundStyle(.secondary)
                            case .warning: Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.negative)
                            }
                            Text(line.text).font(.callout)
                                .foregroundStyle(line.kind == .warning ? Theme.negative : .secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if let fraction = line.fraction { ProgressView(value: fraction).accessibilityHidden(true) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private func kokoroOnlySection(_ n: NaturalVoice) -> some View {
        Section {
            if n.installed {
                Toggle(isOn: Binding(get: { n.enabled }, set: { on in voice.preview.stop(); Task { await m.setNatural(enabled: on) } })) {
                    Text("Speak with this Mac's voice")
                    Text("A realistic voice made on this Mac, played in the call.")
                }
                .disabled(m.pauseBusy)
                if n.enabled {
                    SqueakPicker("Voice", selection: Binding(get: { n.voice }, set: { id in voice.preview.stop(); Task { await m.setNatural(voice: id) } })) {
                        SqueakOptions(NaturalVoice.voices, id: \.id) { SqueakChoice(title: $0.title, value: $0.id) }
                        if !NaturalVoice.voices.contains(where: { $0.id == n.voice }) { SqueakChoice(title: n.voice, value: n.voice) }
                    }
                    .disabled(m.pauseBusy)
                    HStack(spacing: 8) {
                        Button {
                            if voice.preview.active { voice.preview.stop() }
                            else { voice.preview.play(voice: n.voice, client: m.client) }
                        } label: {
                            Label(voice.preview.active ? "Stop sample" : "Play sample",
                                  systemImage: voice.preview.active ? "stop.fill" : "play.fill")
                        }
                        .disabled(m.pauseBusy && !voice.preview.active)
                        .accessibilityLabel(voice.preview.active ? "Stop voice sample" : "Play sample of selected voice")
                        .help("Hear this voice on your Mac without placing a call.")
                        if voice.preview.loading {
                            ProgressView().controlSize(.small).accessibilityLabel("Making voice sample")
                            Text("Making sample…").foregroundStyle(.secondary)
                        } else if voice.preview.playing {
                            Text("Playing on this Mac").foregroundStyle(.secondary)
                        }
                    }
                    if let error = voice.preview.error {
                    Footnote(error)
                    ReportProblemButton(problem: error, place: "Settings › Voice › Sample")
                }
                }
            } else {
                naturalInstall(m.naturalSetup)
            }
            readinessLine(n)
        } header: { Text("Voice") } footer: {
            Footnote("Samples play on this Mac without placing a call. The words never leave it. If speech fails during a call, the plain voice speaks and the call still goes.")
        }
    }

    /// The install, run by the daemon: a button, then visible progress, then a clear end (the toggle appears by itself).
    @ViewBuilder private func naturalInstall(_ setup: NaturalSetupStatus?) -> some View {
        if let setup, setup.isRunning {
            VStack(alignment: .leading, spacing: 6) {
                Text("Setting up the realistic voice")
                if let fraction = setup.fraction { ProgressView(value: fraction) } else { ProgressView().controlSize(.small) }
                Text(setup.progressLine).font(.callout).foregroundStyle(.secondary)
                Text("You can close Settings: it keeps going. Calls use the plain voice until it is ready.")
                    .font(.callout).foregroundStyle(.secondary)
            }
            .accessibilityElement(children: .combine)
        } else {
            LabeledContent {
                Button(setup?.state == .failed ? "Retry" : "Set up realistic voice") { Task { await m.startNaturalSetup() } }
                    .buttonStyle(PrimaryButtonStyle())
            } label: {
                Text("Realistic voice")
                Text("Not installed. Squeak downloads it once (about 350 MB) and makes the speech on this Mac; calls use the plain voice until then.")
            }
            if let setup, setup.state == .failed {
                Label(setup.failureLine, systemImage: "exclamationmark.triangle")
                    .font(.callout).foregroundStyle(Theme.negative)
                    .frame(maxWidth: .infinity, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                ReportProblemButton(problem: setup.failureLine, place: "Settings › Voice › Realistic voice")
            }
            if let note = m.naturalSetupNote { Footnote(note) }
        }
    }
}
