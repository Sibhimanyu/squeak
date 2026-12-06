import Foundation

// DESIGN.md "Terminal panel", Look: the cursor is a blinking block (the system's blink, never a custom timer) in the
// `terminal-cursor` colour, with the character under it drawn in the terminal's own ground so it stays readable. Set explicitly
// on every shell's view (`TerminalStyle`), so a theme or a library default can never change it unnoticed. Pure: the view maps
// these to SwiftTerm's `CursorStyle`, `caretColor` and `caretTextColor`.

public enum TerminalCursor {
    public enum Shape: Equatable, Sendable { case blinkingBlock }

    public static let shape = Shape.blinkingBlock

    public struct Colours: Equatable, Sendable {
        /// The block itself: `terminal-cursor`.
        public var block: UInt32
        /// The character under the block: the terminal's ground.
        public var glyph: UInt32
    }

    public static func colours(dark: Bool) -> Colours {
        let p = dark ? Tokens.Terminal.dark : Tokens.Terminal.light
        return Colours(block: p.cursor, glyph: p.background)
    }
}
