import AppKit
import SqueakMacCore
import SwiftUI

/// Tells whether the newest end of a `ScrollView` is in view, from its scroll geometry (`AtBottom`): placed as a `.background` inside
/// the scroll content, it finds the `NSScrollView` above it and asks the rule on every scroll, every change of the content's size
/// and every change of the viewport's. Because it asks the geometry each time, a relayout can never leave it stuck on a stale
/// answer (the old 1 pt sentinel's `onDisappear` did). `onChange` is told only when the answer flips, and once after attaching.
struct ScrollEdgeReader: NSViewRepresentable {
    var onChange: (Bool) -> Void

    func makeNSView(context: Context) -> Anchor { Anchor() }
    func updateNSView(_ view: Anchor, context: Context) { view.onChange = onChange }
    static func dismantleNSView(_ view: Anchor, coordinator: ()) { view.detach() }

    final class Anchor: NSView {
        var onChange: (Bool) -> Void = { _ in }
        private weak var scroll: NSScrollView?
        private var observers: [NSObjectProtocol] = []
        private var last: Bool?
        private var tries = 0

        override func hitTest(_ point: NSPoint) -> NSView? { nil }

        override func viewWillMove(toWindow newWindow: NSWindow?) {
            if newWindow == nil { detach() }
            super.viewWillMove(toWindow: newWindow)
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard window != nil else { return }
            attach()
        }

        func detach() {
            for o in observers { NotificationCenter.default.removeObserver(o) }
            observers = []; scroll = nil; last = nil; tries = 0
        }

        private func attach() {
            guard scroll == nil, window != nil else { return }
            var v: NSView? = self
            while let x = v, !(x is NSScrollView) { v = x.superview }
            guard let sv = v as? NSScrollView, let doc = sv.documentView else {
                // SwiftUI may add this view before its scroll view exists: try again a few times.
                if tries < 40 { tries += 1; DispatchQueue.main.async { [weak self] in self?.attach() } }
                return
            }
            scroll = sv
            sv.contentView.postsBoundsChangedNotifications = true
            sv.contentView.postsFrameChangedNotifications = true
            doc.postsFrameChangedNotifications = true
            let nc = NotificationCenter.default
            for (name, object) in [(NSView.boundsDidChangeNotification, sv.contentView), (NSView.frameDidChangeNotification, sv.contentView), (NSView.frameDidChangeNotification, doc)] as [(Notification.Name, NSView)] {
                observers.append(nc.addObserver(forName: name, object: object, queue: .main) { [weak self] _ in
                    MainActor.assumeIsolated { self?.ask() }
                })
            }
            ask()
        }

        private func ask() {
            guard let sv = scroll, let doc = sv.documentView else { return }
            let clip = sv.contentView
            let inset = sv.contentInsets
            let now = AtBottom.isAtBottom(
                offset: Double(clip.bounds.origin.y + inset.top), content: Double(doc.frame.height + inset.top + inset.bottom), viewport: Double(clip.bounds.height))
            guard now != last else { return }
            last = now
            onChange(now)
        }
    }
}
