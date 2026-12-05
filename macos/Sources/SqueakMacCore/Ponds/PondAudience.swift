import Foundation

// Where a Pond lives (docs/ponds.md, "Where a Pond lives"): Only on this Mac, On my devices, or Shared with people. The daemon
// computes the word (`audience`, daemon src/flotilla/audience.ts) and what each step needs; this file only words it and says which
// steps the Owner may press, so CI pins them. The view draws what comes back.

public enum PondAudience: String, Sendable, Equatable, CaseIterable {
    case mac, devices, people
}

extension PondSummary {
    /// The daemon's word for where this Pond lives; nil when the daemon sent none (the chip and line then read as they always did).
    public var audience: PondAudience? { audienceWord.flatMap(PondAudience.init(rawValue:)) }
}

/// The Owner's three steps, as the chip's menu draws them: one row each, a checkmark on the current one, and the reason a closed row is closed.
public struct PondPlacement: Sendable, Equatable {
    public enum Choice: String, Sendable, Equatable { case mac, devices, people }

    public struct Option: Sendable, Equatable, Identifiable {
        public var choice: Choice
        public var title: String
        /// The current step.
        public var checked: Bool
        /// Drawn disabled with this as its help text; nil: open.
        public var disabledReason: String?
        /// Choosing it needs a confirmation first (it takes the Pond off the other devices).
        public var confirms: Bool
        public var id: String { choice.rawValue }
    }

    public var current: PondAudience
    public var options: [Option]
    /// The confirmation for going back to this Mac: "Take Alpha off your other devices? It stays on this Mac."
    public var unshareTitle: String
    public var unshareButton: String

    public static let macTitle = "Only on this Mac"
    public static let devicesTitle = "On my devices"
    public static let peopleTitle = "Shared with people\u{2026}"
    /// The chip's words for each step (the people step keeps the Pond's own "Shared with N people").
    public static let macChip = "Only on this Mac"
    public static let devicesChip = "On your devices"
    public static let signInHelp = "Sign in to open this Pond on your other devices"
    public static let removeEveryoneHelp = "Remove everyone first"
    public static let offlineHelp = "Squeak can\u{2019}t reach the Pond right now. This works again when it\u{2019}s back."

    public static func unshareConfirm(name: String) -> String { "Take \(name) off your other devices? It stays on this Mac." }

    /// The three rows for the Owner of a Pond whose audience is known; nil for anyone else (the chip is then only words).
    /// - signedIn: this Mac is signed in to Squeak (On my devices needs the account).
    /// - canWrite: the Pond can be reached now (either change writes to the cloud).
    /// - canInvite: the daemon allows Invite here (its verdict, or false before it was read).
    public static func make(audience: PondAudience?, owns: Bool, hasPond: Bool, signedIn: Bool, canWrite: Bool, canInvite: Bool, name: String) -> PondPlacement? {
        guard owns, hasPond, let audience else { return nil }
        func open(_ choice: Choice, _ title: String, checked: Bool, closed: String?, confirms: Bool = false) -> Option {
            Option(choice: choice, title: title, checked: checked, disabledReason: checked ? nil : closed, confirms: confirms)
        }
        let people = audience == .people
        let mac = open(.mac, macTitle, checked: audience == .mac, closed: people ? removeEveryoneHelp : (canWrite ? nil : offlineHelp), confirms: true)
        let devices = open(.devices, devicesTitle, checked: audience == .devices,
                           closed: people ? removeEveryoneHelp : (!signedIn ? signInHelp : (canWrite ? nil : offlineHelp)))
        // Shared with people opens the Invite sheet: it is the way in, and it stays open from every step (the sheet signs in itself).
        let shared = Option(choice: .people, title: peopleTitle, checked: people, disabledReason: canInvite ? nil : PondDashboardHeader.inviteClosedWords, confirms: false)
        return PondPlacement(current: audience, options: [mac, devices, shared],
                             unshareTitle: unshareConfirm(name: name), unshareButton: "Take off my devices")
    }
}
