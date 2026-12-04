import AppKit
import Observation
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The floating duck's popout and its two companions (spec 27, slices 27.4 and 27.11; mock docs/mocks/2026-12-01/desk-surfaces,
// "Floating duck": click, drop a file, reply bubble). Where it sits, what a drop attaches and when a reply shows are
// SqueakMacCore's (`DuckPopout.swift`); this file is the AppKit that applies them. The popout is the same `DeskGlance` the
// menu bar icon opens.

/// What was dropped on the duck, waiting in the popout's composer slot (27.8's Quick message composer takes it from here).
@MainActor
@Observable
final class DeskAttachments {
    static let shared = DeskAttachments()
    private(set) var pending = DuckDropAttachments()

    func add(_ drops: [DuckDropAttachments.Dropped]) { pending.add(drops) }
    func remove(_ id: DuckDropAttachments.Item.ID) { pending.remove(id: id) }
    func clear() { pending.clear() }
}

// MARK: The popout

/// What the root view needs to draw the arrow: which edge faces the duck and where along it.
@MainActor
@Observable
final class DuckPopoutArrow {
    var edge: DuckPopoutPlacement.Edge = .right
    var offset: CGFloat = 0
}

@MainActor
final class DuckPopoutController {
    static let shared = DuckPopoutController()

    private var panel: MenuPanel?
    private let arrow = DuckPopoutArrow()
    private var localMonitor: Any?
    private var globalMonitor: Any?
    private var observers: [NSObjectProtocol] = []
    private var workspaceObservers: [NSObjectProtocol] = []
    /// The size SwiftUI last asked the panel to be, arrow included.
    private var wanted = CGSize(width: DeskGlanceMetrics.width + DuckPopoutPlacement.arrowLength, height: 520)
    /// The duck's window while the popout is open, so a resize keeps the popout anchored to it.
    private weak var duckPanel: NSWindow?

    var isOpen: Bool { panel?.isVisible == true }

    func toggle(anchoredTo duck: NSWindow) { isOpen ? close() : open(anchoredTo: duck) }

    func open(anchoredTo duck: NSWindow) {
        HeresayBridge.screen("Duck popout")
        MenuBarController.shared.close()
        FloatingDuckController.shared.bubbleDismiss()
        duckPanel = duck
        let panel = self.panel ?? makePanel()
        self.panel = panel
        if let fit = panel.contentView?.fittingSize, fit.width > 1, fit.height > 1 { wanted = fit }
        panel.setFrame(place(), display: false)
        panel.makeKeyAndOrderFront(nil)
        NotificationCenter.default.post(name: .deskGlanceOpened, object: nil)
        installDismissObservers()
    }

    func close() {
        guard isOpen else { return }
        removeDismissObservers()
        panel?.orderOut(nil)
    }

    private func makePanel() -> MenuPanel {
        let model = AppModel.shared
        let p = MenuPanel(contentRect: NSRect(origin: .zero, size: wanted),
                          styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = true
        p.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        p.onEscape = { [weak self] in self?.close() }
        let root = DuckPopoutRoot(arrow: arrow).environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared).environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice)
        let host = MenuHostingView(rootView: root)
        host.sizingOptions = [.intrinsicContentSize]
        host.onWantedSize = { [weak self] size in self?.resize(to: size) }
        p.contentView = host
        return p
    }

    /// The body's size is the panel's less the arrow's reach on whichever axis the arrow sits.
    private func bodySize() -> CGSize {
        let r = DuckPopoutPlacement.arrowLength
        switch arrow.edge {
        case .left, .right: return CGSize(width: wanted.width - r, height: wanted.height)
        case .top, .bottom: return CGSize(width: wanted.width, height: wanted.height - r)
        }
    }

    private func place() -> CGRect {
        guard let duck = duckPanel else { return panel?.frame ?? .zero }
        let visible = (duck.screen ?? NSScreen.main)?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
        let result = DuckPopoutPlacement.place(duck: duck.frame, size: bodySize(), visible: visible)
        arrow.edge = result.arrowEdge
        arrow.offset = result.arrowOffset
        return result.windowFrame
    }

    /// Follows the content's height; the popout stays beside the duck.
    private func resize(to size: CGSize) {
        guard size.width > 1, size.height > 1 else { return }
        wanted = size
        guard let panel, panel.isVisible else { return }
        let frame = place()
        guard frame != panel.frame else { return }
        panel.setFrame(frame, display: true)
        panel.invalidateShadow()
    }

    // MARK: Dismissal

    /// A click anywhere else closes it (the duck's own click toggles, so it is not "elsewhere"); so do another app coming
    /// forward and a Space change. Esc closes it through the panel.
    private func installDismissObservers() {
        removeDismissObservers()
        let clicks: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: clicks) { [weak self] event in
            MainActor.assumeIsolated { self?.handleLocalClick(in: event.window) }
            return event
        }
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: clicks) { [weak self] _ in
            MainActor.assumeIsolated { self?.close() }
        }
        let center = NSWorkspace.shared.notificationCenter
        workspaceObservers = [
            center.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.close() }
            },
            center.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [weak self] note in
                let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
                guard app != NSRunningApplication.current else { return }
                MainActor.assumeIsolated { self?.close() }
            },
        ]
        observers = [
            NotificationCenter.default.addObserver(forName: NSApplication.didResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.close() }
            },
        ]
    }

    private func removeDismissObservers() {
        if let localMonitor { NSEvent.removeMonitor(localMonitor) }
        if let globalMonitor { NSEvent.removeMonitor(globalMonitor) }
        workspaceObservers.forEach(NSWorkspace.shared.notificationCenter.removeObserver)
        observers.forEach(NotificationCenter.default.removeObserver)
        localMonitor = nil; globalMonitor = nil; workspaceObservers = []; observers = []
    }

    private func handleLocalClick(in window: NSWindow?) {
        if let window {
            if window === panel || window === duckPanel || window.parent === panel
                || window.level.rawValue >= NSWindow.Level.popUpMenu.rawValue || SqueakMenuWindows.contains(window) { return }
        }
        close()
    }
}

/// `DeskGlance` with the arrow toward the duck: padding on the arrow's side, and a glass notch half outside the body.
private struct DuckPopoutRoot: View {
    let arrow: DuckPopoutArrow

    var body: some View {
        let r = DuckPopoutPlacement.arrowLength
        let long = r * 2
        let o = arrow.offset
        switch arrow.edge {
        case .left:
            DeskGlance().overlay(alignment: .topLeading) { notch.offset(x: -r, y: o - long / 2) }.padding(.leading, r)
        case .right:
            DeskGlance().overlay(alignment: .topTrailing) { notch.offset(x: r, y: o - long / 2) }.padding(.trailing, r)
        case .top:
            DeskGlance().overlay(alignment: .topLeading) { notch.offset(x: o - long / 2, y: -r) }.padding(.top, r)
        case .bottom:
            DeskGlance().overlay(alignment: .bottomLeading) { notch.offset(x: o - long / 2, y: r) }.padding(.bottom, r)
        }
    }

    /// A 45 degree square whose outer corner points at the duck; the half inside the body is clipped away so the glass is not
    /// drawn twice.
    private var notch: some View {
        let r = DuckPopoutPlacement.arrowLength
        let side = r * 2 / 2.0.squareRoot()
        let horizontal = arrow.edge == .left || arrow.edge == .right
        return Color.clear
            .frame(width: horizontal ? r : r * 2, height: horizontal ? r * 2 : r)
            .overlay {
                Color.clear
                    .frame(width: side, height: side)
                    .squeakGlass(radius: 3)
                    .rotationEffect(.degrees(45))
                    .offset(x: arrow.edge == .left ? r / 2 : arrow.edge == .right ? -r / 2 : 0,
                            y: arrow.edge == .top ? r / 2 : arrow.edge == .bottom ? -r / 2 : 0)
            }
            .clipped()
            .allowsHitTesting(false)
    }
}

// MARK: The composer slot's attachments

/// The files dropped on the duck, as removable chips (the mock's file chip). Sending them is the Quick message composer's
/// (27.8); this is where they wait, so the drop visibly lands.
struct DeskDropChips: View {
    private let store = DeskAttachments.shared

    var body: some View {
        if !store.pending.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                Text("Attached").font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.muted)
                DroppedFileList(items: store.pending.items)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DeskGlanceMetrics.inset).padding(.vertical, 10)
            .overlay(alignment: .top) { Divider() }
        }
    }
}

private struct DroppedFileList: View {
    let items: [DuckDropAttachments.Item]

    var body: some View {
        // Chips wrap by rows of what fits; names are clipped, so a simple vertical stack of lines is enough for a glance.
        VStack(alignment: .leading, spacing: 6) {
            ForEach(items) { item in
                HStack(spacing: 6) {
                    Lucide(item.kind == .image ? .image : .file, size: 14, color: Theme.muted)
                    Text(item.name).font(Typo.meta).foregroundStyle(Theme.ink).lineLimit(1).truncationMode(.middle)
                    Button { DeskAttachments.shared.remove(item.id) } label: {
                        Lucide(.x, size: 12, label: "Remove \(item.name)", color: Theme.muted).frame(width: 18, height: 18).contentShape(Rectangle())
                    }
                    .buttonStyle(.squeakPlain)
                }
                .padding(.horizontal, 8).padding(.vertical, 4)
                .background(Theme.subtle, in: RoundedRectangle(cornerRadius: DeskGlassStyle.chipRadius, style: .continuous))
            }
        }
    }
}

// MARK: The reply bubble

/// A small glass bubble beside the duck: the Duck's name, its reply, Open chat. Never takes focus.
@MainActor
final class DuckBubbleController {
    private var panel: NSPanel?
    private var state = DuckReplyBubble()
    private var lastSend: QuickSend?
    private var endTask: Task<Void, Never>?
    private let view = DuckBubbleModel()

    /// A Quick message just went to this chat (the daemon's key).
    func noteQuickSend(key: String) { lastSend = QuickSend(key: key, at: Date()) }

    /// The latest glance: show the reply that follows the Quick message, if one does.
    func offer(replies: [DeskGlanceState.Reply], duck: NSWindow?, popoutOpen: Bool) {
        guard let duck, duck.isVisible, !popoutOpen else { return }
        guard state.offer(send: lastSend, replies: replies, now: Date()), let reply = state.reply else { return }
        view.reply = reply
        view.phase = .shown
        show(beside: duck)
        schedule()
    }

    func dismiss() {
        state.dismiss()
        endTask?.cancel()
        panel?.orderOut(nil)
        view.phase = .hidden
    }

    func openChat() {
        guard let key = state.reply?.key else { return }
        dismiss()
        AppModel.shared.openDuckChat(key)
    }

    func hover(_ over: Bool) {
        state.hover(over, now: Date())
        view.phase = state.phase(now: Date())
        schedule()
    }

    /// Sleeps until the bubble is gone (a held one waits for the pointer), driving the fade as it goes.
    private func schedule() {
        endTask?.cancel()
        endTask = Task { @MainActor [weak self] in
            while !Task.isCancelled, let self, let end = self.state.endsAt(now: Date()) {
                self.view.phase = self.state.phase(now: Date())
                try? await Task.sleep(for: .milliseconds(Int(max(0.05, min(0.1, end.timeIntervalSinceNow)) * 1000)))
            }
            guard !Task.isCancelled, let self else { return }
            self.view.phase = self.state.phase(now: Date())
            if self.view.phase == .hidden { self.panel?.orderOut(nil) }
        }
    }

    private func show(beside duck: NSWindow) {
        let panel = self.panel ?? makePanel()
        self.panel = panel
        let size = panel.contentView?.fittingSize ?? CGSize(width: 220, height: 64)
        let visible = (duck.screen ?? NSScreen.main)?.visibleFrame ?? CGRect(x: 0, y: 0, width: 1440, height: 900)
        let result = DuckPopoutPlacement.place(duck: duck.frame, size: size, visible: visible)
        panel.setFrame(result.frame, display: true)
        panel.orderFrontRegardless()
    }

    private func makePanel() -> NSPanel {
        let p = BubblePanel(contentRect: NSRect(x: 0, y: 0, width: 220, height: 64),
                            styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = NSWindow.Level(rawValue: NSWindow.Level.floating.rawValue + 1)
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        let host = NSHostingView(rootView: DuckBubbleView(model: view, onOpen: { [weak self] in self?.openChat() }, onHover: { [weak self] in self?.hover($0) }))
        host.sizingOptions = [.intrinsicContentSize]
        p.contentView = host
        return p
    }
}

private final class BubblePanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

@MainActor
@Observable
final class DuckBubbleModel {
    var reply: DeskGlanceState.Reply?
    var phase: DuckReplyBubble.Phase = .hidden
}

private struct DuckBubbleView: View {
    let model: DuckBubbleModel
    let onOpen: () -> Void
    let onHover: (Bool) -> Void

    private var opacity: Double {
        switch model.phase {
        case .hidden: 0
        case .shown: 1
        case .fading(let p): 1 - p
        }
    }

    var body: some View {
        if let reply = model.reply {
            VStack(alignment: .leading, spacing: 4) {
                (Text(reply.duckName ?? reply.title ?? "Duck").font(Typo.meta.weight(.semibold)) + Text("  ") + Text(reply.text).font(Typo.meta))
                    .foregroundStyle(Theme.ink).lineLimit(4).fixedSize(horizontal: false, vertical: true)
                Button("Open chat", action: onOpen)
                    .buttonStyle(.squeakPlain).font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.ink.opacity(0.7))
            }
            .padding(.horizontal, 10).padding(.vertical, 8)
            .frame(width: 200, alignment: .leading)
            .deskGlass(radius: 14)
            .padding(10)
            .opacity(opacity)
            .animation(Motion.standard, value: model.phase)
            .onHover(perform: onHover)
            .accessibilityElement(children: .combine)
        }
    }
}
