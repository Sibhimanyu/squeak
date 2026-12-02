import Foundation

/// Settings › Phone calls: the decisions the page and `VoiceModel` make, pure and tested here (05.19).

/// Which PIN form is open on the page.
public enum VoicePinForm: Equatable, Sendable { case change, turnOff, turnOn, forgot, forgotNew }

/// What happens to the PIN form after an action was sent.
public enum VoicePinAfterRun: Equatable, Sendable {
    /// It worked: wipe the typed PINs and close the form.
    case closeAndWipe
    /// It did not: the current PIN is cleared, the new ones are kept to fix a typo.
    case clearCurrent
    /// The Mac could not reach the caller: everything is kept to try again.
    case keep
}

public enum VoiceRules {
    /// The line under the extension field.
    public static func footnote(callee: String?, defaultCallee: String?, mode: String) -> String {
        let how = mode == "gateway" ? "The Home Assistant add-on places the call." : "This Mac places the call."
        let who = callee ?? defaultCallee
        let ringing = who.map { "Squeak rings \($0)." } ?? "No extension is set yet, so no call can be placed."
        return "\(ringing) \(how) Only an extension is accepted here, never an outside number."
    }

    /// "Call me now" is busy while a test is being placed or a call is ringing.
    public static func testBusy(placing: Bool, ringing: Bool) -> Bool { placing || ringing }

    /// Whether a policy change stops asking for the PIN somewhere (it then needs Touch ID or the Mac's password).
    public static func isLoosening(next: PinPolicy, current: PinPolicy) -> Bool {
        (next.outgoing == .skip && current.outgoing != .skip) || (next.incoming == .skip && current.incoming != .skip)
    }

    /// A policy change is taken only while the PIN is set, the page still shows the policy it was made from, and nothing else is in flight.
    public static func mayChangePolicy(pinState: PinState?, policy: PinPolicy?, current: PinPolicy, pinBusy: Bool, ownerChecking: Bool) -> Bool {
        pinState == .set && policy == current && !pinBusy && !ownerChecking
    }

    public static func afterRun(ok: Bool, pinError: String?) -> VoicePinAfterRun {
        if ok { return .closeAndWipe }
        if pinError == nil || pinError?.contains("did not answer") == false { return .clearCurrent }
        return .keep
    }

    /// With a PIN set, the Change and Turn off buttons show until another form opens.
    public static func setButtonsShown(form: VoicePinForm?) -> Bool { form == nil || form == .change || form == .turnOff }

    public enum ForgotRow: Equatable, Sendable { case none, link, newPin }

    /// The "Forgot your PIN?" link, or its follow-up form once the owner proved it is them.
    public static func forgotRow(state: PinState, form: VoicePinForm?) -> ForgotRow {
        guard state == .set || state == .unknown else { return .none }
        if form == .forgotNew { return .newPin }
        if form != .change && form != .turnOff { return .link }
        return .none
    }

    /// The warning that anyone who answers could answer the agents.
    public static func showsLooseningNote(state: PinState?, policy: PinPolicy) -> Bool {
        state == .off || ((state == .set || state == PinState.none) && policy.outgoing == .skip)
    }

    /// Save is off for an empty custom character, while busy, or when nothing changed from what is saved.
    public static func personaSaveDisabled(style: VoicePersona.Style, custom: String, saved: VoicePersona, busy: Bool) -> Bool {
        let draft = VoicePersona(style: style, custom: custom)
        return !draft.isSavable || busy || (saved.style == .custom && saved.custom == VoicePersona.cleaned(custom))
    }

    /// The custom description typed so far, clipped to what the daemon keeps.
    public static func cappedCustom(_ text: String) -> String {
        text.count > VoicePersona.maxCustomLength ? String(text.prefix(VoicePersona.maxCustomLength)) : text
    }

    /// The speech engines as two lists: installed first, then the ones that can be set up.
    public static func engineGroups(_ engines: [NaturalEngine]) -> (installed: [NaturalEngine], more: [NaturalEngine]) {
        (engines.filter(\.installed), engines.filter { !$0.installed })
    }

    public struct EngineRow: Equatable, Sendable {
        public var inUse: Bool
        public var installing: Bool
        public var failed: Bool
    }

    public static func engineRow(engine: NaturalEngine, current: String, setup: NaturalSetupStatus?) -> EngineRow {
        EngineRow(inUse: engine.id == current,
                  installing: setup?.isRunning == true && setup?.concerns(engine.id) == true,
                  failed: setup?.state == .failed && setup?.concerns(engine.id) == true)
    }

    /// While a voice is being made ready the page reads the state every two seconds.
    public static func pollsReadiness(isPreparing: Bool?) -> Bool { isPreparing == true }

    /// The call shown in the history sheet: the picked one, else the newest.
    public static func selectedCallID(ids: [String], selected: String?) -> String? {
        guard !ids.isEmpty else { return nil }
        return ids.first { $0 == selected } ?? ids.first
    }
}
