import AppKit
import SqueakMacCore
import SwiftUI

/// Full screen without a bar. macOS still slides its own titlebar (with the three buttons) down when the pointer reaches
/// the top; here that titlebar is made to show nothing: the standard buttons are hidden and the titlebar container is
/// transparent, so no strip is ever drawn and the window has no toolbar to reserve one. Squeak draws its own controls
/// (`FullScreenLightsView`) in the sidebar's top row, and this controller decides when they are in: a poll of the
/// pointer (30 Hz, only in full screen; `NSEvent.mouseLocation` needs no permission, and a mouse monitor would miss the
/// menu bar's strip) fed to `FullScreenReveal`.
@MainActor
final class FullScreenLightsController {
    static let shared = FullScreenLightsController()
    private weak var window: NSWindow?
    private var timer: Timer?
    private var reveal = FullScreenReveal()
    /// The sidebar's top row and the controls group, as views: their rectangles are read live from the window each tick
    /// (macOS pushes the content down while its menu bar is out, so no fixed distance from the screen's top is right).
    private weak var rowView: NSView?
    private weak var lightsView: NSView?

    func register(row: NSView?, lights: NSView?) {
        if let row { rowView = row }
        if let lights { lightsView = lights }
    }

    /// A view's rectangle in screen coordinates (bottom-left origin), nil when it is not in a window.
    private static func screenRect(of v: NSView?) -> NSRect? {
        guard let v, let win = v.window, v.bounds.width > 0 else { return nil }
        return win.convertToScreen(v.convert(v.bounds, to: nil))
    }

    private static let hiddenButtons: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]

    func enter(_ w: NSWindow) {
        window = w
        reveal.reset()
        Self.hideSystemChrome(w, hidden: true)
        timer?.invalidate()
        let t = Timer(timeInterval: 1.0 / 30, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
        RunLoop.main.add(t, forMode: .common)
        timer = t
    }

    func exit(_ w: NSWindow) {
        timer?.invalidate(); timer = nil
        reveal.reset()
        Self.hideSystemChrome(w, hidden: false)
        set(false, animated: false)
    }

    private func tick() {
        // Not full screen, or the window cannot be seen: nothing to poll (the timer stops at `exit`; this covers the gap).
        guard let w = window, w.styleMask.contains(.fullScreen), w.occlusionState.contains(.visible) else { return }
        guard NSApp.isActive, let screen = w.screen ?? NSScreen.main else {
            if reveal.revealed { reveal.reset(); set(false, animated: true) }
            return
        }
        let p = NSEvent.mouseLocation
        let inScreen = screen.frame.contains(p) || p.y >= screen.frame.maxY   // the very top edge is outside `contains`
        let fromTop = screen.frame.maxY - p.y
        // AppKit re-shows the buttons each time it reveals its titlebar, which it does only with the pointer at the top:
        // keep them off there; away from the top (hidden, nothing to do) the poll is just this pointer read.
        guard reveal.needsLook(fromTop: inScreen ? fromTop : .infinity) else { return }
        Self.hideSystemChrome(w, hidden: true)
        let top = screen.frame.maxY
        var overControls = false
        if inScreen, let r = Self.screenRect(of: lightsView) {
            overControls = FullScreenLights.isOver(x: p.x, fromTop: fromTop, minX: r.minX, maxX: r.maxX,
                                                   minFromTop: top - r.maxY, maxFromTop: top - r.minY)
        }
        // The row's real bottom, measured; before it is laid out, assume the row sits right under the menu bar.
        let rowBottom = Self.screenRect(of: rowView).map { top - $0.minY } ?? Metrics.header
        // A notched screen's menu bar is taller than the menu's own 24pt.
        let menuBar = max(24, NSApp.mainMenu?.menuBarHeight ?? 24, screen.safeAreaInsets.top)
        let now = reveal.update(now: Date(), fromTop: inScreen ? fromTop : .infinity, menuBarHeight: menuBar, rowBottom: rowBottom, overControls: overControls)
        set(now, animated: true)
    }

    private func set(_ revealed: Bool, animated: Bool) {
        let model = AppModel.shared
        guard model.fullScreenLightsRevealed != revealed else { return }
        // Slide in with the standard motion; with Reduce Motion the row jumps and the controls fade (FullScreenLightsView).
        if animated, !Motion.reduceMotion { withAnimation(Motion.standard) { model.fullScreenLightsRevealed = revealed } }
        else { model.fullScreenLightsRevealed = revealed }
    }

    /// The buttons, and the titlebar container that would draw a strip behind them. The container is found by the
    /// class name of the close button's ancestors (NSTitlebarContainerView), never by position.
    static func hideSystemChrome(_ w: NSWindow, hidden: Bool) {
        // Only writes what differs: setting the same value still dirties AppKit's titlebar and costs a layout pass.
        for type in hiddenButtons { if let b = w.standardWindowButton(type), b.isHidden != hidden { b.isHidden = hidden } }
        var v = w.standardWindowButton(.closeButton)?.superview
        while let view = v {
            if String(describing: type(of: view)).contains("NSTitlebarContainerView") {
                let alpha: CGFloat = hidden ? 0 : 1
                if view.alphaValue != alpha { view.alphaValue = alpha }
                break
            }
            v = view.superview
        }
        silenceRevealWindow(w, hidden: hidden)
    }

    /// In full screen the titlebar container lives in AppKit's own reveal window, which slides down with the menu bar and
    /// paints its own backing (the band). It is made clear and fully transparent while hidden; guarded by class name.
    private static func silenceRevealWindow(_ w: NSWindow, hidden: Bool) {
        guard let rw = w.standardWindowButton(.closeButton)?.window else { return }
        guard TitlebarSurface.isFullScreenTitlebarWindow(className: String(describing: type(of: rw)), isContentWindow: rw === w) else { return }
        if hidden {
            if rw.isOpaque { rw.isOpaque = false }
            if rw.backgroundColor != .clear { rw.backgroundColor = .clear }
            if rw.hasShadow { rw.hasShadow = false }
            if rw.alphaValue != 0 { rw.alphaValue = 0 }
        } else if rw.alphaValue != 1 {
            rw.alphaValue = 1
        }
    }
}

/// Squeak's own window controls, DESIGN.md §8.10: macOS's size, spacing and colours (12pt circles, 8pt apart; red, yellow,
/// green). Close closes the window, Minimise is disabled in full screen (as in macOS), the green one leaves full screen.
/// Glyphs (x, minus, arrows) show while the pointer is on the group.
struct FullScreenLightsView: View {
    @Environment(AppModel.self) private var model
    @State private var hovering = false

    var body: some View {
        HStack(spacing: FullScreenLights.gap) {
            light(Color(nsColor: NSColor(hex: 0xFF5F57)), glyph: "xmark", enabled: true, label: "Close") { model.conversationWindow?.performClose(nil) }
            light(Color(nsColor: NSColor(hex: 0xFEBC2E)), glyph: "minus", enabled: false, label: "Minimise") {}
            light(Color(nsColor: NSColor(hex: 0x28C840)), glyph: "arrow.up.left.and.arrow.down.right", enabled: true, label: "Exit full screen") {
                model.conversationWindow?.toggleFullScreen(nil)
            }
        }
        .onHover { hovering = $0 }
        .background(ScreenViewReader { FullScreenLightsController.shared.register(row: nil, lights: $0) })
    }

    private func light(_ colour: Color, glyph: String, enabled: Bool, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            ZStack {
                Circle().fill(enabled ? colour : Color.gray.opacity(0.45))
                if hovering, enabled {
                    Image(systemName: glyph).font(.system(size: 7, weight: .heavy)).foregroundStyle(Color.black.opacity(0.6))
                }
            }
            .frame(width: FullScreenLights.diameter, height: FullScreenLights.diameter)
        }
        .buttonStyle(.squeakPlain).disabled(!enabled).accessibilityLabel(label)
    }
}

/// Hands its backing NSView to `onView` so the controller can read its rectangle in screen coordinates, live.
struct ScreenViewReader: NSViewRepresentable {
    let onView: (NSView) -> Void
    func makeNSView(context: Context) -> NSView {
        let v = NSView()
        DispatchQueue.main.async { onView(v) }
        return v
    }
    func updateNSView(_ v: NSView, context: Context) { onView(v) }
}
