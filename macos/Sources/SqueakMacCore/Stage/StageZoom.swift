import Foundation

// DESIGN.md "Stage": the zoom of a picture the Stage shows on its dotted ground (Figcraft's live render). Decided here so a test
// pins it and the view only draws: the fit scale, the clamp, the steps (the Canvas viewer's own `CanvasZoom` stops, one ladder for
// both) and what "Fit 62%" says. A zoom that follows the fit (nothing chosen yet) keeps following it as the window resizes; the
// moment the person zooms, the chosen scale sticks until Fit resets it.

public struct StageZoom: Equatable, Sendable {
    /// The picture's scale when it fits whole in the viewport; never above 100% (a small picture is not blown up).
    public private(set) var fitScale: Double = 1
    /// The scale the person chose by pinch, ⌘+ or ⌘−; nil while the zoom follows the fit.
    public private(set) var chosen: Double?

    public init() {}

    public var scale: Double { chosen ?? fitScale }
    /// Following the fit: the "Fit" label is lit and a resize changes the scale.
    public var isFit: Bool { chosen == nil }
    /// "62%" (the Canvas viewer's wording).
    public var percentText: String { CanvasZoom.percentText(scale) }

    /// The scale at which `content` fits whole inside `viewport` less `margin` on every side, clamped, at most 1.
    public static func fitScale(content: CGSize, viewport: CGSize, margin: Double = 0) -> Double {
        guard content.width > 0, content.height > 0 else { return 1 }
        let w = Double(viewport.width) - 2 * margin, h = Double(viewport.height) - 2 * margin
        guard w > 0, h > 0 else { return CanvasZoom.range.lowerBound }
        return CanvasZoom.clamp(min(1, min(w / Double(content.width), h / Double(content.height))))
    }

    /// The picture or the window changed size: a followed fit moves with it, a chosen scale stays.
    public mutating func updateFit(content: CGSize, viewport: CGSize, margin: Double = 0) {
        fitScale = Self.fitScale(content: content, viewport: viewport, margin: margin)
        if let c = chosen, Self.same(c, fitScale) { chosen = nil }
    }

    /// Fit: the zoom follows the fit again.
    public mutating func fit() { chosen = nil }

    /// ⌘+: the next step above the current scale (at the top it stays).
    public mutating func zoomIn() { set(CanvasZoom.step(scale, in: true)) }
    /// ⌘−: the next step below.
    public mutating func zoomOut() { set(CanvasZoom.step(scale, in: false)) }

    /// A pinch: `base` is the scale when it began, `magnification` the gesture's running factor (1 = unchanged).
    public mutating func pinch(from base: Double, magnification: Double) {
        set(base * max(0.05, magnification))
    }

    /// Chooses a scale (clamped); one that lands on the fit is the fit.
    public mutating func set(_ scale: Double) {
        let s = CanvasZoom.clamp(scale)
        chosen = Self.same(s, fitScale) ? nil : s
    }

    private static func same(_ a: Double, _ b: Double) -> Bool { abs(a - b) < 1e-4 }
}
