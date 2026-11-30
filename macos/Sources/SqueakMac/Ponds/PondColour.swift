import AppKit
import SqueakMacCore
import SwiftUI

// DESIGN.md §3.1 and §8.10, the Pond colour pass. Duck yellow is the accent (the selected pond, the primary buttons
// on Pond surfaces, your avatar's ring) and never a state or a warning. Each pond has a soft tint derived from its
// id, and people have avatar colours; both are `PondTint`'s (SqueakMacCore), measured for contrast in its tests.

enum PondColour {
    private static func dynamic(_ f: @escaping (_ dark: Bool) -> NSColor) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in f(appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua) })
    }

    private static func ns(_ c: PondTint.RGB) -> NSColor { NSColor(srgbRed: c.r, green: c.g, blue: c.b, alpha: 1) }

    /// The selected pond's accent and your avatar's ring: duck on dark; on light `duck-text`, because duck itself is
    /// 1.37:1 on white (§3.4) and an accent has to be seen.
    static let accent = dynamic { $0 ? NSColor(hex: Tokens.duck) : NSColor(hex: Tokens.duckText) }

    /// A pond's soft tint; a project not in a pond has none (`selected`).
    /// The chosen named colour when the pond has one, else the hue from its id.
    @MainActor static func tint(_ pondId: String?) -> Color {
        guard let pondId else { return Theme.selected }
        if let seed = PondsModel.shared.seed(forPondId: pondId) { return dynamic { ns(PondTint.rgb(seed: seed, dark: $0)) } }
        return dynamic { ns(PondTint.rgb(for: pondId, dark: $0)) }
    }

    /// The accent drawn beside a pond's icon (the overview card's bar, the selected pond's mark): the logo's most vivid
    /// colour, kept at 3:1 on the card (`PondAccent`); a pond with no icon or chosen colour keeps today's tint (the
    /// duck accent for a selected mark: `fallback`).
    @MainActor static func pondAccent(_ pondId: String?, fallback: Color? = nil) -> Color {
        guard let pondId, let seed = PondsModel.shared.accentSeed(forPondId: pondId) else { return fallback ?? tint(pondId) }
        return dynamic { ns(PondAccent.rgb(seed: seed, dark: $0)) }
    }

    // DESIGN.md §3.5, Pond tint: the open pond's accent as a faint wash, from `PondWash` (SqueakMacCore: opacity per role,
    // blend, contrast guard). A surface with no pond gets nothing, so it keeps its neutral.

    /// The pond a surface belongs to: the open pond page's, else the pond of the chat on screen.
    @MainActor static func openPond(_ session: HostSession?) -> String? {
        PondsModel.shared.homeProject ?? session.flatMap { PondsModel.shared.key(of: $0) }
    }

    @MainActor private static func washSeed(_ pondId: String?) -> PondSeed? {
        guard let pondId else { return nil }
        // Callers pass a directory key (a project id) or a pond id: the colour the person chose, else the logo's.
        return PondsModel.shared.seed(forKey: pondId) ?? .hue(PondTint.hue(for: pondId))
    }

    /// The pond's accent at a role's opacity (guarded for text contrast); `.clear` with no pond. Lay it over the neutral
    /// fill, not instead of it.
    @MainActor static func wash(_ pondId: String?, _ role: PondWash.Role) -> Color {
        guard let seed = washSeed(pondId) else { return .clear }
        return dynamic { dark in
            // A wash is the Pond's quiet tint (chroma and lightness capped); only a line or ring uses the vivid accent.
            let a = PondWash.quiet(role, seed: seed, dark: dark) ?? PondWash.accent(seed: seed, dark: dark)
            return NSColor(srgbRed: a.r, green: a.g, blue: a.b, alpha: PondWash.opacity(role, accent: a, dark: dark))
        }
    }

    /// The selected tab's underline: the pond's accent, `ink` with no pond.
    @MainActor static func tabIndicator(_ pondId: String?) -> Color {
        guard washSeed(pondId) != nil else { return Theme.ink }
        return wash(pondId, .tabIndicator)
    }

    /// The composer's focus ring: the pond's accent at low opacity, `lineStrong` with no pond.
    @MainActor static func focusRing(_ pondId: String?) -> Color {
        washSeed(pondId) == nil ? Theme.lineStrong : wash(pondId, .focusRing)
    }

    /// A swatch of a named colour (the settings row).
    static func swatch(hue: Double) -> Color { dynamic { ns(PondTint.rgb(hue: hue, dark: $0)) } }

    /// A person's colour: stable from their name.
    static func avatar(_ index: Int) -> Color {
        dynamic { ns(PondTint.avatar(index: index, dark: $0)) }
    }

    /// A primary button's fill and label: ink on duck in both appearances (12.9:1, §3.4).
    static let primaryFill = Color(nsColor: NSColor(hex: Tokens.duck))
    static let primaryPressed = Color(nsColor: NSColor(hex: Tokens.duckWing))
    static let primaryText = Color(nsColor: NSColor(hex: Tokens.duckOutline))
}

/// §8.9's primary on a Pond surface: duck fill, ink label, light and dark. Elsewhere the primary is unchanged.
struct PondPrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(Typo.label)
            .foregroundStyle(isEnabled ? PondColour.primaryText : Theme.muted)
            .padding(.horizontal, 12)
            .frame(minHeight: 28)
            .background(
                isEnabled ? (configuration.isPressed ? PondColour.primaryPressed : PondColour.primaryFill) : Theme.surfaceRaised,
                in: RoundedRectangle(cornerRadius: Radius.control))
            .pointerHand(isEnabled)
    }
}
