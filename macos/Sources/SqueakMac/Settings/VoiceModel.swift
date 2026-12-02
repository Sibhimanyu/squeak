import Foundation
import LocalAuthentication
import Observation
import SqueakMacCore

/// A control the phone-call setup checklist asks Settings › Phone calls to bring up.
enum VoiceSettingsTarget { case extensionToRing, pin }

/// Settings › Phone calls: what the page holds besides drawing (05.19). The voice view, its saves and the gateway
/// live in `ChannelsModel` (the daemon's voice state); this model owns the page's own state (the extension being
/// typed, the persona draft, the PIN form, the sample player, the sheets) and the actions that use it. The decisions
/// are `VoiceRules` in SqueakMacCore. Owned by `AppModel` (`model.voice`) and passed by environment.
@MainActor @Observable
final class VoiceModel {
    @ObservationIgnored let channels: ChannelsModel

    var typed = ""
    var loaded = false
    var pinForm: VoicePinForm?
    var current = ""
    var newPin = ""
    var repeatPin = ""
    var ownerChecking = false
    var pairingGateway = false
    var showingCalls = false
    let preview = VoicePreview()
    var personaStyle: VoicePersona.Style = .terse
    var personaCustom = ""
    /// One-time destination requested by the phone-call setup checklist.
    var target: VoiceSettingsTarget?

    init(channels: ChannelsModel) { self.channels = channels }

    private var m: ChannelsModel { channels }

    /// The page was opened: its own state starts fresh, as it did when the page held it itself.
    func beginVisit() {
        typed = ""; loaded = false; pinForm = nil
        current = ""; newPin = ""; repeatPin = ""
        ownerChecking = false; pairingGateway = false; showingCalls = false
        personaStyle = .terse; personaCustom = ""
    }

    /// The first read of the daemon's voice view fills the editable fields once.
    func loadFields() {
        guard !loaded else { return }
        typed = m.voice?.callee ?? ""
        if let p = m.voice?.persona { personaStyle = p.style; personaCustom = p.custom }
        loaded = true
    }

    /// The checklist's request, taken once.
    func takeTarget() -> VoiceSettingsTarget? {
        guard let target else { return nil }
        self.target = nil
        return target
    }

    func changed(_ v: VoiceSettings) -> Bool { VoiceSettings.normalized(typed) != v.callee }

    func save() { Task { await m.setVoiceCallee(typed); typed = m.voice?.callee ?? typed } }

    func footnote(_ v: VoiceSettings) -> String {
        VoiceRules.footnote(callee: v.callee, defaultCallee: v.defaultCallee, mode: v.mode)
    }

    /// Terse and Friendly take effect at once; Custom waits for its description and Save.
    func personaStyleChanged(to style: VoicePersona.Style) {
        if style != .custom { Task { await m.setPersona(VoicePersona(style: style)) } }
    }

    func personaCustomChanged(to text: String) {
        let capped = VoiceRules.cappedCustom(text)
        if capped != text { personaCustom = capped }
    }

    func savePersona() { Task { await m.setPersona(VoicePersona(style: personaStyle, custom: personaCustom)) } }

    func personaSaveDisabled(saved: VoicePersona) -> Bool {
        VoiceRules.personaSaveDisabled(style: personaStyle, custom: personaCustom, saved: saved, busy: m.pauseBusy)
    }

    // MARK: PIN form

    func open(_ f: VoicePinForm) { wipe(); m.clearPinMessages(); pinForm = f }
    func close() { wipe(); m.clearPinMessages(); pinForm = nil }
    private func wipe() { current = ""; newPin = ""; repeatPin = "" }

    /// Runs the action; the typed PINs are cleared once it has been sent, kept only to fix a typo.
    func run(_ go: @escaping () async -> Bool) {
        Task {
            let ok = await go()
            switch VoiceRules.afterRun(ok: ok, pinError: m.pinError) {
            case .closeAndWipe: wipe(); pinForm = nil
            case .clearCurrent: current = ""
            case .keep: break
            }
        }
    }

    /// "Forgot your PIN?": the owner proves it is them (Touch ID or the Mac's login password), then chooses.
    func forgot() {
        m.clearPinMessages(); wipe()
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            m.reportPinError("This Mac cannot check that it is you right now.")
            return
        }
        ownerChecking = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Choose a new Squeak call PIN") { ok, _ in
            Task { @MainActor in
                self.ownerChecking = false
                if ok { self.pinForm = .forgotNew } else { self.m.reportPinError("It was not confirmed that it is you, so the PIN is unchanged.") }
            }
        }
    }

    func setPolicy(_ next: PinPolicy, current: PinPolicy) {
        guard VoiceRules.mayChangePolicy(pinState: m.voice?.pinState, policy: m.voice?.policy, current: current, pinBusy: m.pinBusy, ownerChecking: ownerChecking) else { return }
        m.clearPinMessages()
        guard next != current else { return }
        if !VoiceRules.isLoosening(next: next, current: current) {
            Task {
                guard m.voice?.pinState == .set, m.voice?.policy == current, !m.pinBusy else { return }
                await m.setPinPolicy(outgoing: next.outgoing, incoming: next.incoming)
            }
            return
        }
        let context = LAContext()
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            m.reportPinError("This Mac cannot check that it is you right now.")
            return
        }
        ownerChecking = true
        context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Stop asking for the Squeak call PIN") { ok, _ in
            Task { @MainActor in
                self.ownerChecking = false
                if ok {
                    guard self.m.voice?.pinState == .set, self.m.voice?.policy == current, !self.m.pinBusy else { return }
                    await self.m.setPinPolicy(outgoing: next.outgoing, incoming: next.incoming)
                } else { self.m.reportPinError("It was not confirmed that it is you, so nothing changed.") }
            }
        }
    }
}
