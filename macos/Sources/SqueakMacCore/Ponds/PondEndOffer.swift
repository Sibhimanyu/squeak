import Foundation

// What the daemon's PondEnding module offers for a Pond (docs/ponds.md, "Ending a Pond"): Delete, Leave or Remove, in the
// words to draw. The daemon alone decides local versus shared; a view only draws what is here and sends `end(kind:)`.

public enum PondEndKind: String, Sendable, Equatable, Decodable { case delete, leave, forget }

public struct PondEndWords: Sendable, Equatable, Decodable {
    /// The sidebar and settings menu item, with its ellipsis: "Delete Pond…", "Leave Pond…".
    public var menu: String
    public var title: String
    public var message: String
    /// The destructive button of the confirm dialog.
    public var button: String

    public init(menu: String, title: String, message: String, button: String) {
        self.menu = menu; self.title = title; self.message = message; self.button = button
    }
}

public struct PondEndOffer: Sendable, Equatable, Decodable {
    public var primary: PondEndKind
    public var words: PondEndWords
    /// A sentence when it cannot be done right now (the cloud cannot be reached); drawn instead of the button.
    public var blockedBy: String?

    enum CodingKeys: String, CodingKey { case primary, words, blockedBy }

    /// The default of a hand-built `PondSummary` (tests); the daemon always sends a real offer.
    public static let placeholder = PondEndOffer(primary: .leave, words: PondEndWords(menu: "", title: "", message: "", button: ""))

    public static let placeholderOwner = PondEndOffer(primary: .delete, words: PondEndWords(menu: "", title: "", message: "", button: ""))

    public init(primary: PondEndKind, words: PondEndWords, blockedBy: String? = nil) {
        self.primary = primary; self.words = words; self.blockedBy = blockedBy
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        guard let raw = c.lenient(String.self, .primary), let primary = PondEndKind(rawValue: raw) else {
            throw DecodingError.dataCorruptedError(forKey: .primary, in: c, debugDescription: "unknown end")
        }
        self.primary = primary
        words = try c.decode(PondEndWords.self, forKey: .words)
        blockedBy = c.lenient(String.self, .blockedBy).flatMap { $0.isEmpty ? nil : $0 }
    }
}

/// An end that has not finished: "Deleting…", or "Couldn't finish deleting Alpha." with the daemon's reason and Try again.
public struct PondEndingProgress: Sendable, Equatable, Decodable {
    /// Which end: nil for the way back to this Mac (`unsharing`), which is not one of the three ends and must never be retried as one.
    public var kind: PondEndKind?
    /// "Taking Alpha off your devices\u{2026}": the Pond is going back to Only on this Mac.
    public var unsharing: Bool
    public var line: String
    public var failed: String?

    enum CodingKeys: String, CodingKey { case kind, line, failed }

    public init(kind: PondEndKind?, line: String, failed: String? = nil, unsharing: Bool = false) {
        self.kind = kind; self.line = line; self.failed = failed; self.unsharing = unsharing
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let raw = c.lenient(String.self, .kind)
        unsharing = raw == "unshare"
        kind = raw.flatMap(PondEndKind.init(rawValue:))
        line = try c.decode(String.self, forKey: .line)
        failed = c.lenient(String.self, .failed)
    }
}

/// The three states of sharing, as the daemon computes them.
public enum PondSharingState: String, Sendable, Equatable { case local, sharing, shared }

extension PondSummary {
    /// `local` until a share starts, `sharing` while one is unfinished, `shared` after; a row with no word reads by `local`.
    public var sharingState: PondSharingState {
        sharing.flatMap(PondSharingState.init(rawValue:)) ?? (local ? .local : .shared)
    }

    /// Invite is on every Pond this person owns, a local one with no Ducks included (the invite shares it first). The Pond's page
    /// `can` answers once it is read; before that the row has no verdicts, so the daemon's end offer does (only an owner is offered Delete).
    public func mayInvite(can: PondCan? = nil) -> Bool { can?.allows(.invite) ?? (endOffer.primary == .delete) }
}
