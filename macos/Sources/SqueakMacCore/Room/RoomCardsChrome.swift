import Foundation

// The Room's own header line and composer words (the approved Room cards mock, stills 06): "heresay  Room \u{00B7} 3 Ducks" with
// "2 working" and "1 needs you" at the right, and the composer's placeholder. The counts are Attention's (`AttentionHeader`, the
// daemon's); the Mac counts nothing and draws a count only when it is above zero.

public enum RoomCardsChrome {
    public struct Header: Sendable, Equatable {
        public var title: String
        /// "Room \u{00B7} 3 Ducks".
        public var subtitle: String
        /// "2 working"; nil at none.
        public var working: String?
        /// "1 needs you"; nil at none.
        public var needsYou: String?
    }

    /// `ducks` is the Pond's open Ducks (the page's own count, as the Dashboard's); `counts` is the daemon's header.
    public static func header(pond: String, ducks: Int, counts: AttentionHeader?) -> Header {
        let name = pond.trimmingCharacters(in: .whitespacesAndNewlines)
        let n = ducks == 1 ? "1 Duck" : "\(ducks) Ducks"
        let working = counts.flatMap { $0.working > 0 ? "\($0.working) working" : nil }
        let needs = counts.flatMap { $0.needsYou > 0 ? "\($0.needsYou) needs you" : nil }
        return Header(title: name.isEmpty ? "Room" : name, subtitle: ducks > 0 ? "Room \u{00B7} \(n)" : "Room", working: working, needsYou: needs)
    }

    /// "Message the Room, or @Hazel to start a Task": the first Duck of the Pond is the example; with none it says "@mention a Duck".
    public static func composerPlaceholder(duckNames: [String]) -> String {
        let first = duckNames.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
        return "Message the Room, or \(first.map { "@" + $0 } ?? "@mention a Duck") to start a Task"
    }

    /// "now: reading `lib/fees.ts`": the lead word of the card's step line.
    public static let nowLead = "now:"
}
