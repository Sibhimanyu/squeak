import AppKit
import SwiftUI

/// Shared bits of the small panels: the metrics Usage and Keep awake share, the muted section heading, and the reader of the
/// screen a panel sits on. The menu-bar popout itself is `DeskGlance`.
enum PopoverMetrics {
    static let width: CGFloat = 400
    /// Left/right inset of a row's content, so headings and rows share one edge.
    static let inset: CGFloat = 14
}

/// Section heading: 13pt semibold, muted, like "Listening Mode" in the Sound menu.
struct MenuHeading: View {
    let title: String
    init(_ title: String) { self.title = title }

    var body: some View {
        Text(title)
            .font(.system(size: 13, weight: .semibold))
            .foregroundStyle(Theme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityAddTraits(.isHeader)
    }
}

/// Reports the usable height of the screen the hosting window is on, and follows the window to
/// another display. Nothing here reads a process-global screen: until the view is in a window the
/// callback is not called and the owner keeps its fallback.
struct ScreenHeightReader: NSViewRepresentable {
    let onChange: @MainActor (CGFloat?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeNSView(context: Context) -> TrackingView {
        let view = TrackingView()
        context.coordinator.attach(to: view, onChange: onChange)
        return view
    }

    func updateNSView(_ view: TrackingView, context: Context) {
        context.coordinator.onChange = onChange
    }

    static func dismantleNSView(_ view: TrackingView, coordinator: Coordinator) {
        coordinator.detach()
    }

    /// Tells its owner when it joins or leaves a window.
    final class TrackingView: NSView {
        var windowChanged: (@MainActor (NSWindow?) -> Void)?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let window = window
            MainActor.assumeIsolated { windowChanged?(window) }
        }
    }

    @MainActor final class Coordinator {
        var onChange: @MainActor (CGFloat?) -> Void = { _ in }
        // Tokens are removed on the main actor in `detach`; `deinit` is a backstop.
        private nonisolated(unsafe) var tokens: [NSObjectProtocol] = []
        private weak var window: NSWindow?

        func attach(to view: TrackingView, onChange: @escaping @MainActor (CGFloat?) -> Void) {
            self.onChange = onChange
            view.windowChanged = { [weak self] window in self?.follow(window) }
        }

        func detach() {
            removeObservers()
            window = nil
        }

        private func follow(_ window: NSWindow?) {
            removeObservers()
            self.window = window
            guard let window else { return }
            let center = NotificationCenter.default
            let wake: @Sendable (Notification) -> Void = { [weak self] _ in
                MainActor.assumeIsolated { self?.report() }
            }
            tokens = [
                center.addObserver(forName: NSWindow.didChangeScreenNotification, object: window, queue: .main, using: wake),
                center.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main, using: wake),
            ]
            report()
        }

        private func report() {
            onChange(window?.screen?.visibleFrame.height)
        }

        private func removeObservers() {
            for token in tokens { NotificationCenter.default.removeObserver(token) }
            tokens = []
        }

        deinit {
            for token in tokens { NotificationCenter.default.removeObserver(token) }
        }
    }
}
