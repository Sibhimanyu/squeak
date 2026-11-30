import Foundation
import SqueakIcons

/// What a stream's dot-grid glyph says (DESIGN.md §3.3: state colours; the duck's yellow is never a state). Derived here,
/// from the daemon's `chatStatus` only: the surfaces draw it and decide nothing.
public enum StreamGlyphState: Equatable, Sendable {
    case idle, working, waiting, failed, unread

    /// The glyph state of one chat's mark: a 1:1 map of the mark's kind (the mark itself is read from `chatStatus`).
    public init(mark: ChatMark?) {
        switch mark?.kind {
        case .waiting: self = .waiting
        case .failed: self = .failed
        case .unread: self = .unread
        case .working: self = .working
        case nil: self = .idle
        }
    }

    /// Only the leaf that works moves: a rollup (a stream, a pond) whose chats are on screen shows no working glyph,
    /// because each working chat already shows its own. Waiting and failed still show their own marks.
    public func asRollup(childrenVisible: Bool) -> StreamGlyphState { self == .working && childrenVisible ? .idle : self }

    /// The working glyph's one rule (DESIGN.md §3.3): drawn only while something under this mark works right now,
    /// animated (a distinct non-pixel icon under Reduce Motion); idle, unread, waiting and failed draw none (waiting and
    /// failed have their own marks, unread is the title's weight).
    public func glyph(reduceMotion: Bool) -> GlyphPresentation { GlyphPresentation.of(working: self == .working, reduceMotion: reduceMotion) }

    /// The word VoiceOver and tooltips add after the stream's name; nil when there is nothing to say.
    public var words: String? {
        switch self {
        case .idle: nil
        case .working: "working"
        case .waiting: "waiting on you"
        case .failed: "failed"
        case .unread: "finished, not opened yet"
        }
    }

    /// "Hong Kong, working".
    public func label(for name: String) -> String { [name, words].compactMap { $0 }.joined(separator: ", ") }
}
