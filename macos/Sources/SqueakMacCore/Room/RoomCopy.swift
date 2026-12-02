import Foundation

/// Every sentence the Room says about itself being empty, loading or failing, in one table (DESIGN.md §9: plain words,
/// no jargon). `RoomCopyTests` scans it for the words a person should never read here.
public enum RoomCopy {
    public static let loadFailedTitle = "Couldn\u{2019}t load the Room"
    public static let loadFailedDetail = "Check your connection, then try again."
    public static let tryAgain = "Try again"

    public static let emptyTitle = "This Room is quiet"
    public static let emptyTalk = "Talk to everyone here, or @ a Duck to ask it for something."
    public static let emptyShowsUp = "What you say and what Ducks do will show up here."

    public static let loadingOlder = "Loading earlier messages"
    public static let olderFailed = "Couldn\u{2019}t load earlier messages."

    public static let sending = "Sending\u{2026}"
    public static let notSent = "Not sent"
    public static let retry = "Retry"
    public static let jumpToLatest = "Jump to latest"

    /// Under a Member's message the Owner's Mac has not answered yet.
    public static func waitingForMac(_ ownerName: String?) -> String {
        if let n = ownerName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty { return "Waiting for \(n)\u{2019}s Mac" }
        return "Waiting for the Owner\u{2019}s Mac"
    }

    /// The mention list when the typed name matches no Duck and no person.
    public static func noOneCalled(_ typed: String) -> String { "No one called \u{201C}\(typed)\u{201D}" }

    /// "<Owner>'s Mac" when the Owner is someone else and named; "The Owner's Mac" when not named.
    public static func ownerMac(_ ownerName: String?) -> String {
        if let n = ownerName?.trimmingCharacters(in: .whitespacesAndNewlines), !n.isEmpty { return "\(n)\u{2019}s Mac" }
        return "The Owner\u{2019}s Mac"
    }

    /// The Mac answered but is too old for the Room. A Member is told whose Mac it is.
    public static func unavailable(member: Bool, ownerName: String?) -> String {
        member
            ? "\(ownerMac(ownerName)) needs a newer Squeak before the Room works."
            : "Update Squeak to use the Room."
    }

    /// A Member whose messaging the Owner turned off.
    public static func messagingOff(ownerName: String?) -> String {
        let who = ownerName.flatMap { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? nil : $0 } ?? "The Owner"
        return "\(who) has turned off messaging for you in this Room."
    }

    public static func all(ownerName: String? = "Asha") -> [String] {
        [loadFailedTitle, loadFailedDetail, tryAgain, emptyTitle, emptyTalk, emptyShowsUp, loadingOlder, olderFailed, noOneCalled("zed"),
         ownerMac(ownerName), ownerMac(nil), unavailable(member: true, ownerName: ownerName), unavailable(member: true, ownerName: nil),
         unavailable(member: false, ownerName: nil), sending, notSent, retry, jumpToLatest, waitingForMac(ownerName), waitingForMac(nil), messagingOff(ownerName: ownerName), messagingOff(ownerName: nil)]
    }
}
