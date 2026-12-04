import Foundation

// The logic of the Quick message panel (spec 27.8-27.10): the shared `ItemComposer` in a floating glass panel. Who it goes
// to across every Pond, `@` to switch, what the person is looking at in other apps (offered, never attached by itself), and
// the panel's small rules. Pure; the panel only draws it.

/// A Pond as the target menu needs it: the id and the name the target line mutes after the Duck.
public struct QuickMessagePond: Sendable, Equatable {
    public var id: String
    public var name: String
    public init(id: String, name: String) { self.id = id; self.name = name }
}

/// A Pond's Room as a row of the target menu.
public struct QuickRoomChoice: Sendable, Equatable, Identifiable {
    public var pond: QuickMessagePond
    /// Why the row is off, in the daemon's words; nil when it may be picked.
    public var disabledReason: String?
    public var id: String { pond.id }
}

public enum QuickMessageTargeting {
    /// Who the panel addresses, across every Pond: the person's own pick while that Duck is around, else the Duck of the chat a
    /// notification opened it for (which stays even if it cannot take a message: Send then says why), else the last Duck talked
    /// to, else the newest Duck that can take a message. With none, "New Duck in" the first Pond; nil with no Pond at all.
    public static func resolve(
        ducks: [ItemComposerDuck], ponds: [QuickMessagePond], picked: String? = nil, explicit: String? = nil, lastTalkedTo: String? = nil
    ) -> ItemComposerTarget? {
        func found(_ id: String?) -> ItemComposerDuck? { id.flatMap { id in ducks.first { $0.id == id } } }
        // "The Room" of a Pond, picked from the menu, while that Pond is around.
        if let picked, picked.hasPrefix(roomPrefix), let pond = ponds.first(where: { roomPick($0.id) == picked }) {
            return .room(pondId: pond.id, pondName: pond.name)
        }
        if let d = found(picked) { return .duck(d) }
        if let d = found(explicit) { return .duck(d) }
        if let d = found(lastTalkedTo), d.canReceive { return .duck(d) }
        if let d = ducks.filter(\.canReceive).max(by: { $0.recency < $1.recency }) { return .duck(d) }
        return ponds.first.map { .newDuck(pondId: $0.id, pondName: $0.name) }
    }

    static let roomPrefix = "room:"
    /// The pick that stands for a Pond's Room (Duck ids never start with it).
    public static func roomPick(_ pondId: String) -> String { roomPrefix + pondId }

    /// "The Room" rows of the target menu, one per Pond. A person who may not post there (a viewer) gets the row off, with the
    /// daemon's own sentence; no verdicts yet leaves it on, as the Room composer does.
    public static func roomChoices(ponds: [QuickMessagePond], can: (String) -> PondCan) -> [QuickRoomChoice] {
        ponds.map { pond in
            let verdicts = can(pond.id)
            let blocked = verdicts.verdicts != nil && !verdicts.allows(.postRoom)
            return QuickRoomChoice(pond: pond, disabledReason: blocked ? (verdicts.reason(.postRoom) ?? "You can read this Pond but not post in its Room.") : nil)
        }
    }

    /// The target menu: every Duck of every Pond, open ones first, newest first inside each.
    public static func choices(ducks: [ItemComposerDuck]) -> [ItemComposerDuck] {
        ducks.enumerated().sorted { a, b in
            if a.element.isOpen != b.element.isOpen { return a.element.isOpen }
            if a.element.recency != b.element.recency { return a.element.recency > b.element.recency }
            return a.offset < b.offset
        }.map(\.element)
    }
}

/// Typing `@` switches the target: a lone `@` at the start of the field or after a space opens the Duck list and is not kept
/// as text.
public enum QuickMessageAt {
    public static func isTrigger(_ text: String) -> Bool {
        guard text.hasSuffix("@") else { return false }
        let before = text.dropLast()
        return before.isEmpty || before.last?.isWhitespace == true
    }

    public static func removingTrigger(_ text: String) -> String { isTrigger(text) ? String(text.dropLast()) : text }
}

/// One thing the panel offers to look at with the message. Nothing is attached until the person clicks it.
public struct QuickContextOffer: Sendable, Equatable, Identifiable {
    public enum Kind: String, Sendable, Equatable { case text, window, screenshot }
    public var kind: Kind
    /// What it offers, in the words of the button: "Selected text", "Safari \u{00B7} Pricing".
    public var title: String
    /// The chip a click attaches (`ItemComposerState.offer`); nil for the screenshot, which takes a picture then.
    public var chip: ItemContextChip?
    public var id: String { chip?.id ?? kind.rawValue }

    /// The screenshot button: always there; the picture is taken when it is pressed.
    public static let screenshot = QuickContextOffer(kind: .screenshot, title: "Screenshot", chip: nil)
}

public enum QuickContextOffers {
    /// What the front app showed when the panel opened. Any part may be nil (no permission, nothing selected).
    public struct Seen: Sendable, Equatable {
        public var selectedText: String?
        public var appName: String?
        public var windowTitle: String?
        public var url: String?
        /// The front app is Squeak itself: nothing to offer.
        public var isOwnApp: Bool
        public init(selectedText: String? = nil, appName: String? = nil, windowTitle: String? = nil, url: String? = nil, isOwnApp: Bool = false) {
            self.selectedText = selectedText; self.appName = appName; self.windowTitle = windowTitle; self.url = url; self.isOwnApp = isOwnApp
        }
    }

    /// The longest selection sent whole; more is cut with an ellipsis.
    public static let maxSelection = 4000
    static let labelLength = 40

    /// The offers for what was seen, and always the screenshot button last. Selected text comes first.
    public static func make(_ seen: Seen) -> [QuickContextOffer] {
        var out: [QuickContextOffer] = []
        if !seen.isOwnApp {
            if let raw = seen.selectedText?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty {
                let whole = raw.count > maxSelection ? String(raw.prefix(maxSelection)) + "\u{2026}" : raw
                let flat = raw.split(whereSeparator: \.isWhitespace).joined(separator: " ")
                let short = flat.count > labelLength ? String(flat.prefix(labelLength)) + "\u{2026}" : flat
                let chip = ItemContextChip(id: "text:\(whole.hashValue)", kind: .text, label: "Selected text \u{00B7} \u{201C}\(short)\u{201D}", detail: whole)
                out.append(QuickContextOffer(kind: .text, title: "Selected text", chip: chip))
            }
            let app = seen.appName?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            let title = seen.windowTitle?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            let url = seen.url?.trimmingCharacters(in: .whitespacesAndNewlines).nilIfEmpty
            if title != nil || url != nil {
                let name = [app, title ?? url].compactMap { $0 }.joined(separator: " \u{00B7} ")
                let chip = ItemContextChip(id: "window:\(name)", kind: .window, label: name, detail: title != nil ? url : nil)
                out.append(QuickContextOffer(kind: .window, title: name, chip: chip))
            }
        }
        out.append(.screenshot)
        return out
    }

    /// The offers still on the table: those whose chip is not attached yet.
    public static func remaining(_ offers: [QuickContextOffer], attached: [ItemContextChip]) -> [QuickContextOffer] {
        offers.filter { offer in offer.chip.map { chip in !attached.contains { $0.id == chip.id } } ?? true }
    }
}

/// The accent ring around the panel: calm at rest, gently moving only while dictating, and never under Reduce Motion.
public enum QuickMessageRing {
    public static func moves(dictating: Bool, reduceMotion: Bool) -> Bool { dictating && !reduceMotion }
}

private extension String {
    var nilIfEmpty: String? { isEmpty ? nil : self }
}
