import AppKit
import SwiftUI
import SqueakMacCore

// docs/specs/23-ui-polish.md item 3. Sharing is powered by Flotilla; the feature is never called that. This one mark sits in
// the footers of shared-Pond surfaces only (Sharing and People in Pond settings, the Invite sheet), never in the Room, the
// sidebar or a chat. The supplied one-colour artwork (brand/logo/svg/flotilla-mark.svg) is drawn as a template in the muted
// text colour, and in the accent on hover; it is not redrawn, stretched or recoloured per boat (brand/logo/FLOTILLA-PROVENANCE.md).
struct PoweredByFlotilla: View {
    @State private var hovering = false
    /// The artwork is 520 x 420; below the brand's 24 pt guidance a footnote-sized footer line is the one place it is used small.
    private static let height: CGFloat = 14
    private static let aspect: CGFloat = 520.0 / 420.0

    /// Decoded once; a template so the one colour comes from the text colour around it.
    private static let mark: NSImage? = {
        guard let image = BrandAssets.url("flotilla-mark.svg").flatMap({ NSImage(contentsOf: $0) }) else { return nil }
        image.isTemplate = true
        return image
    }()

    var body: some View {
        let colour = hovering ? PondColour.accent : Theme.muted
        Button { NSWorkspace.shared.open(FlotillaMark.site) } label: {
            HStack(spacing: Space.xs) {
                if let mark = Self.mark {
                    Image(nsImage: mark).renderingMode(.template).resizable().scaledToFit()
                        .frame(width: Self.height * Self.aspect, height: Self.height)
                }
                Text(verbatim: FlotillaMark.label).font(Typo.footnote)
            }
            .foregroundStyle(colour)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .onHover { hovering = $0 }
        .help("Open the Flotilla site")
        .accessibilityLabel(FlotillaMark.label)
        .accessibilityHint("Opens the Flotilla site in your browser")
    }
}
