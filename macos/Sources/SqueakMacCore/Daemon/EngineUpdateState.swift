import Foundation

/// Whether the running engine is older than this app and an update to it is on its way (06.6a/06.6c made the Mac require
/// fields only a current engine sends). Pure: it reads `DaemonFacts` and the held-back-restart flag, and must never probe or decide a plan.
public enum EngineUpdateState: Equatable, Sendable {
    case current
    /// The bundled build is newer than the installed one, or the host restart is held back for running chats.
    case finishing

    public static let line = "Squeak\u{2019}s engine is finishing an update."

    public static func of(facts: DaemonFacts, hostRestartPending: Bool = false) -> EngineUpdateState {
        // A checkout is the owner's dev loop and is never updated by the app.
        if facts.plistArguments != nil && !facts.plistIsManaged { return .current }
        guard let bundled = DaemonVersion(facts.bundledVersion) else { return hostRestartPending ? .finishing : .current }
        // An update that was rolled back is not on its way; Repair owns that wording.
        if facts.failedVersion == bundled.raw { return .current }
        if hostRestartPending { return .finishing }
        guard let installed = DaemonVersion(facts.installedVersion) else { return .current }
        return bundled.replaces(installed) ? .finishing : .current
    }

    /// The calm sentence for a failed Ponds or Room read, or nil to keep today's behaviour: only an unreadable answer
    /// (a strict decode that failed) while the engine is finishing an update.
    public static func calmLine(for error: Error, state: EngineUpdateState) -> String? {
        guard case NativeHostError.badResponse = error, state == .finishing else { return nil }
        return line
    }

    /// Reads the facts only when the error is an unreadable answer, so an ordinary failure costs nothing.
    public static func calmLine(after error: Error) async -> String? {
        guard case NativeHostError.badResponse = error else { return nil }
        let facts = await LiveDaemonEffects().gatherFacts(userRequested: false)
        return calmLine(for: error, state: of(facts: facts, hostRestartPending: EngineCatchUpStore().pending))
    }
}
