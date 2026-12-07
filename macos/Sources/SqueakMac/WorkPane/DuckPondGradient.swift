import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

/// The top surface's tint: the Pond's quiet tint (chroma and lightness capped, low opacity), easing out over `PondWash.topFadeHeight`
/// into the ground by `PondWash.stops` (smoothstep, so no band and no visible end). Same treatment in light and dark; the colour resolves
/// per appearance. A static gradient: no animation, no blur.
struct DuckPondGradient: View {
    let colour: Color

    init(pond: String?) { colour = PondColour.wash(pond, .duckTop) }
    init(colour: Color) { self.colour = colour }

    var body: some View {
        LinearGradient(
            stops: PondWash.stops(count: 32).map { Gradient.Stop(color: colour.opacity($0.opacity), location: $0.location) },
            startPoint: .top, endPoint: .bottom)
            .frame(height: CGFloat(PondWash.topFadeHeight))
    }
}

private struct PondWashKey: EnvironmentKey { static let defaultValue: String? = nil }

extension EnvironmentValues {
    /// The open pond whose wash the columns draw (set once by ConversationWindow; nil draws the plain ground).
    var pondWashKey: String? {
        get { self[PondWashKey.self] }
        set { self[PondWashKey.self] = newValue }
    }
}

/// One column's opaque ground: `Theme.bg` with the Pond's wash on it, from the very top of the window (under the unified title bar, by
/// layout only) down over `PondWash.topFadeHeight`. The wash is purely vertical, so every column that draws this from the window
/// top reads as one seamless surface, and each stays opaque while it slides (nothing shows through a moving pane). The sidebar keeps
/// its own material and never draws this.
struct PondWashLayer: View {
    let pond: String?

    var body: some View {
        ZStack(alignment: .top) {
            Theme.bg
            DuckPondGradient(pond: pond)
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
    }
}

private struct PondWashGround: ViewModifier {
    @Environment(\.pondWashKey) private var pond
    func body(content: Content) -> some View { content.background { PondWashLayer(pond: pond) } }
}

extension View {
    /// The column's opaque ground with the Pond wash (see `PondWashLayer`).
    func pondWashGround() -> some View { modifier(PondWashGround()) }
}

private struct PondWashContinued: ViewModifier {
    @Environment(\.pondWashKey) private var pond

    func body(content: Content) -> some View {
        content
            .background(Theme.bg)
            .overlay(alignment: .top) {
                if pond != nil {
                    // The surface's top in the window: the column's wash starts at the window top, so shift this copy up by that much.
                    GeometryReader { geo in
                        DuckPondGradient(pond: pond)
                            .offset(y: CGFloat(PondWash.gradientOffset(pageTop: Double(geo.frame(in: .global).minY))))
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                    }
                    .clipped().allowsHitTesting(false).accessibilityHidden(true)
                }
            }
    }
}

extension View {
    /// An opaque surface under the tab strip (the Stage) that still wears the Pond's wash: the same window-anchored gradient the
    /// columns draw, continued rather than restarted at this surface's top. Nothing without an open Pond.
    func pondWashContinued() -> some View { modifier(PondWashContinued()) }
}
