import AppKit
import SqueakIcons
import SqueakMacCore
import SqueakMarkup
import SwiftUI

/// DESIGN.md §3 and §11 as SwiftUI colours (mirrors the iPhone app's Theme).
enum Theme {
    private static func adaptive(_ dark: UInt32, _ light: UInt32) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            return NSColor(hex: isDark ? dark : light)
        })
    }

    // Brand (DESIGN.md §3.1, §11). `duck` is a fill, never text on a light ground. `beak` and
    // `duckOutline` are the artwork's own colours: they are here to mirror §11, not for UI use.
    static let duck = Color(nsColor: NSColor(hex: Tokens.duck))
    static let duckWing = Color(nsColor: NSColor(hex: Tokens.duckWing))
    static let duckText = Color(nsColor: NSColor(hex: Tokens.duckText))

    // Neutrals (§3.2, §11).
    static let bg = adaptive(Tokens.Dark.bg, Tokens.Light.bg)
    /// The artifact canvas's pasteboard behind the white artboards: the window `bg` in dark, the pressed grey in light.
    static let pasteboard = adaptive(Tokens.Dark.bg, Tokens.Light.selectedStrong)
    static let sidebar = adaptive(Tokens.Dark.sidebar, Tokens.Light.sidebar)
    static let surface = adaptive(Tokens.Dark.surface, Tokens.Light.surface)
    /// Light is white, so anything raised also carries a `line` border.
    static let surfaceRaised = adaptive(Tokens.Dark.surfaceRaised, Tokens.Light.surfaceRaised)
    /// Selected row, hover and the selected tab: one step above `surfaceRaised`.
    static let selected = adaptive(Tokens.Dark.selected, Tokens.Light.selected)
    static let selectedStrong = adaptive(Tokens.Dark.selectedStrong, Tokens.Light.selectedStrong)
    static let panelTranslucent = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 36 / 255, green: 33 / 255, blue: 30 / 255, alpha: 0.92) : NSColor(white: 1, alpha: 0.88)
    })
    static let panelGlass = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(srgbRed: 36 / 255, green: 33 / 255, blue: 30 / 255, alpha: 0.40) : NSColor(white: 1, alpha: 0.45)
    })
    /// A grouped area inside the menu-bar panel, a step off the glass.
    static let panelBand = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(hex: Tokens.Dark.selected).withAlphaComponent(0.6) : NSColor(white: 0, alpha: 0.045)
    })
    static let line = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(white: 1, alpha: 0.10) : NSColor(hex: Tokens.Light.selectedStrong)
    })
    static let lineStrong = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? NSColor(white: 1, alpha: 0.20) : NSColor(srgbRed: 0.08, green: 0.06, blue: 0.06, alpha: 0.10)
    })
    static let ink = adaptive(Tokens.Dark.ink, Tokens.Light.ink)
    /// A file path inside text: the warm copper of the reference app on dark (DESIGN.md §3 notes `#CCA694`), `duck-text` on light.
    static let pathTint = adaptive(0xCCA694, Tokens.duckText)
    static let muted = adaptive(Tokens.Dark.muted, Tokens.Light.muted)
    static let subtle = adaptive(Tokens.Dark.subtle, Tokens.Light.subtle)

    // State colours (§3.3 v3). `negative`: failure and the destructive. `warning`: a thin glyph stroke and a card
    // edge only (§3.1). `working`: ocean blue, a chat at work. `done`: the unread dot, the duck's yellow, only for unread. `success` (green) is diffs and checks; `info` links.
    static let negative = adaptive(Tokens.Dark.negative, Tokens.Light.negative)
    static let warning = adaptive(Tokens.Dark.warning, Tokens.Light.warning)
    static let working = adaptive(Tokens.Dark.working, Tokens.Light.working)
    static let done = adaptive(Tokens.Dark.done, Tokens.Light.done)
    /// 19.7: the resting tint of a Room row that @mentions you: the unread token, quiet (never the failure red).
    static let mentionRow = done.opacity(0.12)
    static let success = adaptive(Tokens.Dark.success, Tokens.Light.success)
    static let info = adaptive(Tokens.Dark.info, Tokens.Light.info)
    static let idle = adaptive(Tokens.Dark.idle, Tokens.Light.idle)
    static let offline = adaptive(Tokens.Dark.offline, Tokens.Light.offline)

    /// Primary button (§8.9): duck fill with ink text on dark; ink fill with white text on light,
    /// because yellow fails on white (§3.4). Pressed is `duck-wing` on dark, a touch lighter on light.
    static let primaryFill = adaptive(Tokens.duck, Tokens.Light.ink)
    static let primaryPressed = Color(nsColor: NSColor(name: nil) { a in
        a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
            ? NSColor(hex: Tokens.duckWing) : NSColor(hex: Tokens.Light.ink).withAlphaComponent(0.8)
    })
    static let primaryText = adaptive(Tokens.duckOutline, 0xFFFFFF)
}

extension NSColor {
    convenience init(hex: UInt32) {
        self.init(
            srgbRed: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255, alpha: 1
        )
    }
}

/// The working glyph on the mark grid, drawn larger than its layout slot: the slot keeps its width (a row never grows or
/// jumps between states) and the glyph's vignette fades its overflow, so it never reads as a box. It takes no hits.
struct WorkingGlyph: View {
    var color: Color = Theme.working
    /// The layout slot's width.
    var slot: CGFloat = 24
    /// Where the glyph sits in the slot: `.trailing` overflows to the left only.
    var alignment: Alignment = .center
    /// `.compact` for a mark beside a title (its visible pixels stay inside a 20-24 pt slot); `.mark` for wider sites.
    var grid: TideGlyph.Grid = .mark

    var body: some View {
        TideGlyph(color: color, grid: grid)
            .frame(width: slot, height: 12, alignment: alignment)
            .allowsHitTesting(false)
    }
}

/// One mark drawn at its size (§8.1): the tide glyph (the quiet one at 70%), the status marks 14-18pt.
struct ChatMarkGlyph: View {
    let mark: ChatMark
    /// A row's subtitle: the working glyph takes exactly its own width and starts at the leading edge (no overflow).
    var leading = false

    var body: some View {
        switch mark.kind {
        case .working:
            Group {
                if leading { WorkingGlyph(slot: TideGlyph.Grid.mark.size.width, alignment: .leading, grid: .mark) }
                else { WorkingGlyph(slot: 24, grid: .compact) }
            }.opacity(mark.quiet ? 0.7 : 1)
        case .waiting: StatusMark(kind: .waiting(count: nil), color: Theme.warning, size: 16)
        case .failed: StatusMark(kind: .failed, color: Theme.negative, size: 14)
        case .unread: StatusMark(kind: .unread, color: Theme.done, size: 18)
        }
    }
}

/// The fixed 28x16pt trailing slot of a row or tab (§8.1): the mark when there is one, else the age. A change
/// cross-fades in the same slot, and the mark carries its words as a tooltip.
struct MarkSlot: View {
    let mark: ChatMark?
    var words: String?
    var age: Date?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            if let mark {
                ChatMarkGlyph(mark: mark).transition(.opacity)
            } else if let age {
                Text(RelativeAge.short(age)).font(Typo.meta).monospacedDigit().foregroundStyle(Theme.subtle).lineLimit(1).transition(.opacity)
            }
        }
        .frame(width: 28, height: 16, alignment: .trailing)
        .animation(Motion.quick, value: mark?.kind)
        .help(mark.map { words ?? $0.words } ?? "")
    }
}

struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typo.label)
            .foregroundStyle(isEnabled ? Theme.primaryText : Theme.muted)
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .background(
                isEnabled ? (configuration.isPressed ? Theme.primaryPressed : Theme.primaryFill) : Theme.surfaceRaised,
                in: RoundedRectangle(cornerRadius: Radius.control)
            )
            .overlay { if !isEnabled { RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line) } }
            .pressFeedback(configuration.isPressed)
            .pointerHand(isEnabled)
    }
}

/// Secondary (§8.9): surface-raised fill, ink text, line border.
struct SecondaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typo.label)
            .foregroundStyle(Theme.ink)
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .background(Theme.surfaceRaised.opacity(configuration.isPressed ? 0.7 : 1), in: RoundedRectangle(cornerRadius: Radius.control))
            .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
            .opacity(isEnabled ? 1 : 0.5)
            .pressFeedback(configuration.isPressed)
            .pointerHand(isEnabled)
    }
}

/// Every update action (footer, menu-bar banner, Settings): plain text, `ink` medium for the first, `muted` for the rest.
/// Never a filled or bordered button. Use with `.buttonStyle(.squeakPlain)`.
struct QuietAction: ViewModifier {
    let primary: Bool
    var size: CGFloat? = 12
    func body(content: Content) -> some View {
        content.font(size.map { .system(size: $0, weight: primary ? .medium : .regular) } ?? .callout.weight(primary ? .medium : .regular))
            .foregroundStyle(primary ? Theme.ink : Theme.muted)
    }
}

/// Quiet (§8.9): text only, `muted`.
struct QuietButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typo.meta)
            .foregroundStyle(Theme.muted)
            .padding(.horizontal, 10)
            .frame(minHeight: 26)
            .opacity(configuration.isPressed ? 0.6 : 1)
            .pressFeedback(configuration.isPressed)
            .pointerHand(isEnabled)
    }
}

/// Product type (§4.2). System fonts only; numbers that change use `.monospacedDigit()`.
enum Typo {
    static let title = Font.system(size: 20, weight: .semibold)
    static let heading = Font.system(size: 15, weight: .semibold)
    static let body = Font.system(size: 13)
    static let label = Font.system(size: 13, weight: .semibold)  // 550 is not a system weight
    static let meta = Font.system(size: 11)
    /// `footnote` (§4.2): the transcript's own small line, a turn's footer and the running time, 12/16.
    static let footnote = Font.system(size: 12)
    static let footnoteMono = Font.system(size: 12, design: .monospaced)
    /// `reading` (§4.2, §8.10): agent text in the transcript, 14/22.
    static let reading = Font.system(size: CGFloat(Tokens.Workbench.readingSize))
    static let code = Font.system(size: 12, design: .monospaced)
    /// `short-code` (§4.2): the invite's six characters, shown big on the invite sheet.
    static let shortCode = Font.system(size: 28, weight: .semibold, design: .monospaced)
}

extension MessageStyle {
    /// Agent text in the workbench transcript: `reading`, 14/22 (§4.2, §8.10); inline code is a `selected` chip.
    static var reading: MessageStyle {
        var s = MessageStyle.squeak
        s.bodySize = CGFloat(Tokens.Workbench.readingSize)
        s.lineSpacing = CGFloat(Tokens.Workbench.readingLeading)
        s.codeSurface = Theme.selected
        // Inline code is a chip (§8.10): `selected` fill, a 1 pt `line` border; a clickable path is tinted `pathTint`, not underlined.
        s.inlineCodeBorder = Theme.line
        s.pathTint = Theme.pathTint
        // Body is near-white (`ink` at 90%), not pure; bold and headings carry the full `ink` weight by being semibold.
        s.ink = Theme.ink.opacity(0.9)
        s.paragraphGap = CGFloat(Tokens.Workbench.paragraphGapEm)
        s.listGap = CGFloat(Tokens.Workbench.listGapEm)
        s.headingGapAbove = CGFloat(Tokens.Workbench.headingAboveEm)
        s.headingGapBelow = CGFloat(Tokens.Workbench.headingBelowEm)
        s.listItemGap = CGFloat(Tokens.Workbench.listItemGap)
        s.listIndentEm = CGFloat(Tokens.Workbench.listIndentEm)
        s.solidBullets = true
        s.inlineCodeScale = 0.9
        s.breakPaths = true
        s.letteredOptions = true
        return s
    }

    /// Messages in Squeak for Mac: DESIGN.md §4.2 sizes, §3.2 colours.
    static var squeak: MessageStyle {
        var s = MessageStyle.mac
        s.ink = Theme.ink; s.muted = Theme.muted; s.subtle = Theme.subtle; s.line = Theme.lineStrong
        s.codeSurface = Theme.surfaceRaised.opacity(0.45)
        s.tableHeader = Theme.surfaceRaised.opacity(0.55)
        s.selectableRuns = true
        return s
    }
}
