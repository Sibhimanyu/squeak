import SqueakMacCore
import SwiftUI

/// Settings › Phone calls › Pin and the call PIN requirements.
extension VoiceSettingsPage {
    // MARK: Pin

    @ViewBuilder func pinSection(_ state: PinState) -> some View {
        Section {
            switch state {
            case .set:
                if VoiceRules.setButtonsShown(form: voice.pinForm) {
                    pinButtons(
                        Button("Change PIN") { voice.open(.change) }.disabled(voice.pinForm == .change),
                        Button("Turn PIN off") { voice.open(.turnOff) }.disabled(voice.pinForm == .turnOff))
                }
                if voice.pinForm == .change {
                    pinField("Current PIN", b.current)
                    pinField("New PIN", b.newPin)
                    pinField("Repeat new PIN", b.repeatPin)
                    pinActions("Change PIN", enabled: !voice.current.isEmpty && !voice.newPin.isEmpty) {
                        await m.changePin(current: voice.current, new: voice.newPin, repeated: voice.repeatPin)
                    }
                } else if voice.pinForm == .turnOff {
                    Footnote("Anyone who answers the call will be able to reply by key without a PIN.")
                    pinField("Current PIN", b.current)
                    pinActions("Turn PIN off", enabled: !voice.current.isEmpty) { await m.turnPinOff(current: voice.current) }
                }
            case .off:
                if voice.pinForm == .turnOn {
                    pinField("New PIN", b.newPin)
                    pinField("Repeat new PIN", b.repeatPin)
                    pinActions("Turn PIN on", enabled: !voice.newPin.isEmpty) { await m.turnPinOn(new: voice.newPin, repeated: voice.repeatPin) }
                } else {
                    Footnote("The PIN is off: anyone who answers the call can reply by key.")
                    pinButtons(Button("Turn PIN on") { voice.open(.turnOn) })
                }
            case .none:
                if voice.pinForm == .turnOn {
                    pinField("New PIN", b.newPin)
                    pinField("Repeat new PIN", b.repeatPin)
                    pinActions("Set PIN", enabled: !voice.newPin.isEmpty) { await m.turnPinOn(new: voice.newPin, repeated: voice.repeatPin) }
                } else {
                    Footnote("No PIN is set. Calls that require one cannot take replies.")
                    pinButtons(Button("Set a PIN") { voice.open(.turnOn) })
                }
            case .unknown:
                Footnote("Checking…")
            }
            do {
                let forgot = VoiceRules.forgotRow(state: state, form: voice.pinForm)
                if forgot == .newPin {
                    Footnote("It is you. Choose a new PIN, or turn the PIN off.")
                    pinField("New PIN", b.newPin)
                    pinField("Repeat new PIN", b.repeatPin)
                    HStack {
                        Button("Set new PIN") { voice.run { await m.resetPin(new: voice.newPin, repeated: voice.repeatPin) } }
                            .disabled(voice.newPin.isEmpty || m.pinBusy)
                        Button("Turn PIN off") { voice.run { await m.resetPin(new: nil, repeated: "") } }.disabled(m.pinBusy)
                        Button("Cancel") { voice.close() }
                    }
                } else if forgot == .link {
                    Button("Forgot your PIN?") { voice.forgot() }
                        .buttonStyle(.link).disabled(voice.ownerChecking || m.pinBusy)
                }
            }
            if let e = m.pinError { Footnote(e) }
            if let n = m.pinNotice { Footnote(n) }
        } header: { Text("Pin") } footer: {
            Footnote("When required, the PIN is asked before a key answers the call. It is kept by whatever places the call, never in this app.")
        }
    }

    // MARK: Policy

    func policySection(_ p: PinPolicy, state: PinState?) -> some View {
        Section {
            policyRow("Calls Squeak makes to you", p.outgoing, state: state, incoming: false) { voice.setPolicy(PinPolicy(outgoing: $0, incoming: p.incoming), current: p) }
            if VoiceRules.showsLooseningNote(state: state, policy: p) {
                Footnote("Anyone who answers your phone could then answer your agents.")
            }
            policyRow("Calls you make to Squeak", p.incoming, state: state, incoming: true) { voice.setPolicy(PinPolicy(outgoing: p.outgoing, incoming: $0), current: p) }
            if let e = m.pinError { Footnote(e) }
            if let n = m.pinNotice, voice.pinForm == nil { Footnote(n) }
        } header: { Text("Call PIN requirements") } footer: {
            Footnote(PinPolicyText.explanation(state: state))
        }
    }

    private func policyRow(_ label: String, _ value: PinPolicyChoice, state: PinState?, incoming: Bool,
                           _ change: @escaping (PinPolicyChoice) -> Void) -> some View {
        LabeledContent {
            if state == .set {
                SqueakPicker(label, selection: Binding(get: { value }, set: { change($0) })) {
                    SqueakChoice(title: "Ask for the PIN", value: PinPolicyChoice.ask)
                    SqueakChoice(title: "Don't ask", value: PinPolicyChoice.skip)
                }.labelsHidden().pickerStyle(.menu).fixedSize().disabled(m.pinBusy || voice.ownerChecking)
            } else {
                Text(PinPolicyText.effective(state: state, choice: value, incoming: incoming))
                    .foregroundStyle(.secondary)
            }
        } label: {
            Text(label)
            if state != .set { Text(PinPolicyText.saved(value)) }
        }
    }

    private func pinButtons<A: View>(_ a: A) -> some View { HStack { a; Spacer() } }
    private func pinButtons<A: View, B: View>(_ a: A, _ b: B) -> some View { HStack { a; b; Spacer() } }

    private func pinField(_ label: String, _ text: Binding<String>) -> some View {
        Group {
            if label == "New PIN" {
                SecureField(label, text: text).focused($pinFocused)
            } else {
                SecureField(label, text: text)
            }
        }
        .textFieldStyle(.roundedBorder).frame(maxWidth: 220)
    }

    private func pinActions(_ title: String, enabled: Bool, _ go: @escaping () async -> Bool) -> some View {
        HStack {
            Button(title) { voice.run(go) }.disabled(!enabled || m.pinBusy)
            Button("Cancel") { voice.close() }
        }
    }
}
