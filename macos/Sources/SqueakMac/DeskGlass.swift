import AppKit
import SwiftUI

/// The one glass look of the desk surfaces (spec 27.2): the menu bar popout, the floating duck's popout and Quick
/// message. Liquid Glass on macOS 26 (`glassEffect`), the system material before it, an opaque fill under Reduce
/// Transparency (DESIGN.md §5); soft depth, continuous corners, a spring on open. It builds on `SqueakGlass`, so offscreen
/// captures get the same flat stand-in.
///
/// Use `.deskGlass()` on the surface's content, and `.deskGlassOpen(isPresented)` for the spring entrance.
enum DeskGlassStyle {
    /// A panel's corner radius: large and continuous, as the mock's 24 pt squircle.
    static let panelRadius: CGFloat = 24
    /// A small glass chip or bubble.
    static let chipRadius: CGFloat = 12
    /// The scale a surface opens from.
    static let openScale: CGFloat = 0.96
}

struct DeskGlassModifier: ViewModifier {
    var radius: CGFloat
    var depth: Bool
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .squeakGlass(radius: radius)
            // Soft depth: a hairline lit from above and two shadows (contact and ambient). Opaque mode keeps a
            // quieter pair so it still lifts off the desktop.
            .overlay(shape.strokeBorder(.white.opacity(reduceTransparency ? 0 : 0.18), lineWidth: 0.5).blendMode(.plusLighter))
            .shadow(color: .black.opacity(depth ? 0.14 : 0), radius: 2, y: 1)
            .shadow(color: .black.opacity(depth ? (reduceTransparency ? 0.16 : 0.24) : 0), radius: 24, y: 14)
    }
}

/// Springs a surface in when `isPresented` turns true: scale from `openScale` about `anchor` and fade; Reduce Motion is a
/// fade only.
struct DeskGlassOpenModifier: ViewModifier {
    var isPresented: Bool
    var anchor: UnitPoint
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .scaleEffect(reduceMotion || isPresented ? 1 : DeskGlassStyle.openScale, anchor: anchor)
            .opacity(isPresented ? 1 : 0)
            .animation(Motion.deskOpen, value: isPresented)
    }
}

extension View {
    /// Draws the view on desk glass. `depth: false` drops the shadows when the host window already casts its own.
    func deskGlass(radius: CGFloat = DeskGlassStyle.panelRadius, depth: Bool = true) -> some View {
        modifier(DeskGlassModifier(radius: radius, depth: depth))
    }

    /// The spring entrance; the surface's host flips `isPresented` once it is on screen.
    func deskGlassOpen(_ isPresented: Bool, anchor: UnitPoint = .top) -> some View {
        modifier(DeskGlassOpenModifier(isPresented: isPresented, anchor: anchor))
    }
}
