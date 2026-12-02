import Foundation

// Slice 19.6: who is here and who is typing, drawn from the relay's short-lived signals (`squeak-live`: here, typing). The
// Mac has no client for those signals yet, so `RoomSignals.empty` is all it holds and nothing draws; these are the pure rules
// the views read the moment a source feeds them. A Duck's "working on it" line is `RoomMessages.working`, already drawn.

/// Account ids of who is here now and who is typing now (this person included; `RoomPresence` leaves them out).
public struct RoomSignals: Sendable, Equatable {
    public var here: [String]
    public var typing: [String]
    public init(here: [String] = [], typing: [String] = []) { self.here = here; self.typing = typing }
    public static let empty = RoomSignals()
}

public enum RoomPresence {
    /// The people (not this one) whose id is in `ids`, in the Pond's order, each once.
    public static func others(_ members: [FlockMember], in ids: [String]) -> [FlockMember] {
        members.filter { !$0.you && ids.contains($0.id) }
    }

    /// "Asha is typing\u{2026}", two names for two, a plain line beyond. First names only; nil when nobody is.
    public static func typingLine(_ names: [String]) -> String? {
        let first = names.map { $0.split(separator: " ").first.map(String.init) ?? $0 }.filter { !$0.isEmpty }
        switch first.count {
        case 0: return nil
        case 1: return "\(first[0]) is typing\u{2026}"
        case 2: return "\(first[0]) and \(first[1]) are typing\u{2026}"
        default: return "Several people are typing\u{2026}"
        }
    }

    /// The avatars' VoiceOver label: "Here now: Asha, Ravi"; nil when nobody is.
    public static func hereLabel(_ names: [String]) -> String? {
        names.isEmpty ? nil : "Here now: " + names.joined(separator: ", ")
    }
}
