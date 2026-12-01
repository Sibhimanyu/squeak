import Foundation

/// What needs the person, as a list words it. The reason is the daemon's (`chatStatus.needsYou.reason`, the one rule in
/// `src/shared/chat-status.ts`): the Mac only maps it to words. The sidebar's pond mark, the Pond Dashboard's tile, the
/// board, the Duck badges and the lists all read it, so they cannot count differently. A row with no `chatStatus`
/// (not ruled on yet) needs nobody.
public enum NeedsYouReason: Equatable, Sendable {
    case approval, answer, plan, looping, stalled, failed

    /// The daemon's reason: its `question` is the Mac's `answer`.
    public init(_ reason: ChatStatus.Reason) {
        switch reason {
        case .approval: self = .approval
        case .question: self = .answer
        case .plan: self = .plan
        case .looping: self = .looping
        case .stalled: self = .stalled
        case .failed: self = .failed
        }
    }

    /// The words a list, a tooltip and VoiceOver use.
    public var words: String {
        switch self {
        case .approval: WaitingKind.approval.words
        case .answer: WaitingKind.answer.words
        case .plan: WaitingKind.plan.words
        case .looping: WaitingKind.looping.words
        case .stalled: WaitingKind.stalled.words
        case .failed: "Failed"
        }
    }
}

public extension HostSession {
    /// Why this chat needs the person, as the daemon said; nil when it does not (or the row has no `chatStatus` yet).
    var needsYouReason: NeedsYouReason? { chatStatus?.needsYou.map { NeedsYouReason($0.reason) } }
}

public enum NeedsYou {
    /// A failure the person has not seen, still young enough to count: the daemon's word (`chatStatus.needsYou.reason`
    /// is `failed`; it stops saying so once the failure is seen, dismissed or a day old).
    public static func failureCounts(_ s: HostSession) -> Bool { s.chatStatus?.needsYou?.reason == .failed }
}

/// One chat that needs the person, as a list draws it.
public struct NeedsYouItem: Equatable, Sendable, Identifiable {
    public var key: SessionKey
    public var title: String
    public var reason: NeedsYouReason
    /// The failure's own words (only for `failed`).
    public var text: String?
    public var at: Date?
    public var id: SessionKey { key }

    /// "Failed: <why>", or the waiting sentence.
    public var sentence: String { reason == .failed ? (text.map { "Failed: \($0)" } ?? "Failed") : reason.words }
}

/// What a pond's one mark says and where a click goes (DESIGN.md §3.3, "Stream and pond marks"): the chats the one rule
/// names, newest first. One chat opens that chat; several open the Pond's Needs-you list.
public enum PondNeedsYou {
    public enum Target: Equatable, Sendable {
        case nothing
        case chat(SessionKey)
        case list
    }

    public static func items(_ chats: [HostSession], title: (HostSession) -> String) -> [NeedsYouItem] {
        chats.compactMap { s -> NeedsYouItem? in
            guard let reason = s.needsYouReason else { return nil }
            return NeedsYouItem(key: s.key, title: title(s), reason: reason, text: reason == .failed ? s.failureText : nil, at: s.lastActivityAt)
        }
        .sorted { ($0.at ?? .distantPast) > ($1.at ?? .distantPast) }
    }

    public static func target(_ items: [NeedsYouItem]) -> Target {
        items.count == 1 ? .chat(items[0].key) : (items.isEmpty ? .nothing : .list)
    }

    /// The hover text: "1 chat failed: Zoom SDK Video Subscription Instability", "2 chats failed: A, B", "3 chats need you: A, B and 1 more".
    public static func help(_ items: [NeedsYouItem], shown: Int = 3) -> String {
        guard !items.isEmpty else { return "" }
        let n = items.count
        let noun = n == 1 ? "1 chat" : "\(n) chats"
        let verb = items.allSatisfy { $0.reason == .failed } ? "failed" : (n == 1 ? "needs you" : "need you")
        let names = items.prefix(shown).map(\.title).joined(separator: ", ")
        let rest = n > shown ? " and \(n - shown) more" : ""
        return "\(noun) \(verb): \(names)\(rest)"
    }
}
