import Foundation

/// What a chat's body draws while its first read is out. A chat with history never shows the new-chat or "No messages yet" state
/// for "not read yet" (a host timeline read has taken 28 s under load): it shows the chat's title and a quiet skeleton, says
/// "Still loading…" with a Retry after `slowAfter`, and says so when the read failed or gave up after `giveUpAfter`.
public enum ChatLoadState: Equatable, Sendable {
    /// The skeleton under the chat's title; `slow` adds "Still loading…" and Retry.
    case skeleton(slow: Bool)
    /// The read failed or timed out: the words, with Retry.
    case failed(String)
    /// Rows are on hand.
    case content
    /// A read answered and there is nothing: the only case that may say "No messages yet".
    case empty

    public static let slowAfter: TimeInterval = 3
    public static let giveUpAfter: TimeInterval = 60
    public static let timedOutWords = "This chat is taking too long to load."

    /// - `elapsed`: seconds since the first read began (0 when it has not).
    /// - `failure`: the read's own error, when it reported one.
    public static func decide(phase: ScreenLoad, elapsed: TimeInterval, failure: String?) -> ChatLoadState {
        switch phase {
        case .content: return .content
        case .empty: return .empty
        case .loading:
            if let failure, !failure.isEmpty { return .failed(failure) }
            if elapsed >= giveUpAfter { return .failed(timedOutWords) }
            return .skeleton(slow: elapsed >= slowAfter)
        }
    }
}
