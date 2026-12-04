import AppKit
import Observation
import SqueakMacCore
import SqueakIcons
import SwiftUI

/// A panel that can never take keyboard focus: not key, not main, so typing stays in the app the owner is using.
private final class FloatingDuckPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

/// A small, native AppKit panel that follows the user across Spaces without taking focus. It hides while a
/// full-screen app is frontmost unless something needs the owner (`DuckVisibility`); ⌃⌥H shows or hides it.
@MainActor
@Observable
final class FloatingDuckController: NSObject {
    static let shared = FloatingDuckController()
    private let defaults = UserDefaults.standard
    private var panel: NSPanel?
    private weak var model: AppModel?

    private let enabledKey = "floatingDuckEnabled"
    private let positionKey = "floatingDuckPosition"
    private(set) var isEnabled = UserDefaults.standard.object(forKey: "floatingDuckEnabled") as? Bool ?? false
    /// ⌃⌥H pressed while a full-screen app hides the duck: show it until the front app or Space changes.
    private var peeking = false
    private var observers: [NSObjectProtocol] = []
    /// Bumped when the person looks (clicks the duck): the view stops hopping until something new needs them.
    private(set) var seenCount = 0
    func looked() { seenCount += 1 }
    /// Pointer reactions (lean, squish, tilt, wobble); the rules and keyframes live in `DuckInteraction`.
    private(set) var interaction = DuckInteraction()

    private var reduceMotion: Bool { NSWorkspace.shared.accessibilityDisplayShouldReduceMotion }

    /// A file is being dragged over the duck: the dashed ring shows (only for a drag that would attach something).
    private(set) var dropTargeted = false
    private let bubble = DuckBubbleController()
    func bubbleDismiss() { bubble.dismiss() }
    /// A Quick message just went to this chat (the daemon's key): a reply that follows shows in the duck's bubble.
    func noteQuickSend(key: String) { bubble.noteQuickSend(key: key) }
    func dropTarget(_ over: Bool) { if dropTargeted != over { dropTargeted = over } }

    /// Files dropped on the duck go into the Quick message panel's tray, which opens so they travel with the next message.
    func dropped(_ drops: [DuckDropAttachments.Dropped]) {
        dropTarget(false)
        guard DuckDropAttachments.accepts(drops) else { return }
        looked()
        QuickComposerController.shared.show()
        QuickComposerController.shared.state.composer.tray.add(drops.map(\.url))
    }

    /// A click: the squish plays, then the duck opens the same popout the menu bar icon does, anchored to itself.
    func activate() {
        interaction.clicked(now: Date())
        let delay = DuckInteraction.actionDelay(reduceMotion: reduceMotion)
        guard delay > 0 else { open(); return }
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delay))
            self?.open()
        }
    }

    private func open() {
        guard let panel else { return }
        looked()
        DuckPopoutController.shared.toggle(anchoredTo: panel)
    }
    func hovered(offsetX: Double) { interaction.hover(offsetX: offsetX, now: Date()) }
    func hoverEnded() { interaction.hoverEnded(now: Date()) }
    func dragged(dx: Double) {
        // Moving the duck leaves the popout and the bubble behind: they close rather than trail it.
        DuckPopoutController.shared.close()
        bubble.dismiss()
        interaction.dragMoved(dx: dx, now: Date())
    }
    func dragReleased() { interaction.dragEnded(now: Date()) }

    func start(model: AppModel) {
        guard !model.demoMode, !model.captureMode else { return }
        self.model = model
        HotKeyCenter.shared.onDuckFire = { [weak self] in self?.toggleFromShortcut() }
        HotKeyCenter.shared.registerDuckShortcut()
        observeDesk()
        refreshVisibility()
    }

    func setEnabled(_ enabled: Bool) {
        defaults.set(enabled, forKey: enabledKey)
        isEnabled = enabled
        peeking = false
        refreshVisibility()
    }

    func toggle() { setEnabled(!isEnabled) }

    func toggleFromShortcut() {
        if panel?.isVisible == true { setEnabled(false) }
        else if !isEnabled { setEnabled(true) }
        else { peeking = true; refreshVisibility() }
    }

    /// The one place the panel is shown or hidden: the pure rule decides, this only applies it.
    func refreshVisibility() {
        guard let model, !model.demoMode, !model.captureMode else { return }
        let visible = DuckVisibility.isVisible(
            fullScreenFront: peeking ? false : Self.frontmostIsFullScreen(),
            needsYou: (model.deskGlance?.needsYou.count ?? 0) > 0, userHidden: !isEnabled)
        if visible { show() } else { hide() }
    }

    private func observeDesk() {
        guard observers.isEmpty, let model else { return }
        let center = NSWorkspace.shared.notificationCenter
        for name in [NSWorkspace.didActivateApplicationNotification, NSWorkspace.activeSpaceDidChangeNotification] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.deskChanged() }
            })
        }
        observers.append(NotificationCenter.default.addObserver(
            forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.deskChanged() } })
        track(model: model)
    }

    private func deskChanged() {
        peeking = false
        refreshVisibility()
        // Entering or leaving full screen animates; the window list settles shortly after the notification.
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(700))
            self?.refreshVisibility()
        }
    }

    private func track(model: AppModel) {
        withObservationTracking {
            _ = model.deskGlance?.needsYou.count
            _ = model.deskGlance?.replies
        } onChange: { [weak self, weak model] in
            Task { @MainActor in
                guard let self, let model else { return }
                self.refreshVisibility()
                self.bubble.offer(replies: model.deskGlance?.replies ?? [], duck: self.panel, popoutOpen: DuckPopoutController.shared.isOpen)
                self.track(model: model)
            }
        }
    }

    /// Full screen is read from the window server: the frontmost app owns a normal-layer window that covers a whole
    /// display, menu bar strip included. Bounds and owner need no Screen Recording permission.
    private static func frontmostIsFullScreen() -> Bool {
        guard let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier,
              pid != ProcessInfo.processInfo.processIdentifier,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return false }
        let windows: [DuckVisibility.WindowInfo] = list.compactMap { info in
            guard let owner = info[kCGWindowOwnerPID as String] as? Int32,
                  let layer = info[kCGWindowLayer as String] as? Int,
                  let dict = info[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: dict) else { return nil }
            return .init(ownerPID: owner, layer: layer, bounds: bounds)
        }
        // Window bounds are top-left origin; NSScreen frames are bottom-left, so flip against the primary display.
        let top = NSScreen.screens.first?.frame.maxY ?? 0
        let screens = NSScreen.screens.map { CGRect(x: $0.frame.minX, y: top - $0.frame.maxY, width: $0.frame.width, height: $0.frame.height) }
        return DuckVisibility.isFullScreen(frontmostPID: pid, windows: windows, screens: screens)
    }

    func show() {
        guard let model, !model.demoMode, !model.captureMode else { return }
        let panel = self.panel ?? makePanel(model: model)
        self.panel = panel
        if !panel.isVisible { panel.setFrame(initialFrame(for: panel), display: false) }
        panel.orderFrontRegardless()
    }

    func hide() {
        DuckPopoutController.shared.close()
        bubble.dismiss()
        panel?.orderOut(nil)
    }

    private func makePanel(model: AppModel) -> NSPanel {
        let p = FloatingDuckPanel(contentRect: NSRect(x: 0, y: 0, width: 104, height: 104),
                        styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = false
        p.level = .floating
        p.hidesOnDeactivate = false
        p.isReleasedWhenClosed = false
        p.isMovableByWindowBackground = false
        p.becomesKeyOnlyIfNeeded = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        p.setAccessibilityLabel("Squeak floating duck")
        let content = FloatingDuckHostingView(rootView: FloatingDuckView(controller: self).environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared).environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice))
        content.onClick = { [weak self] in self?.activate() }
        content.onDropTarget = { [weak self] in self?.dropTarget($0) }
        content.onDrop = { [weak self] in self?.dropped($0) }
        content.onDragMoved = { [weak self] dx in self?.dragged(dx: dx) }
        content.onDragReleased = { [weak self] in self?.dragReleased() }
        content.onDragEnded = { [weak self, weak p] in
            if let p { self?.savePosition(p.frame.origin) }
        }
        p.contentView = content
        return p
    }

    private func initialFrame(for panel: NSPanel) -> NSRect {
        let size = panel.frame.size
        if let saved = defaults.array(forKey: positionKey) as? [Double], saved.count == 2 {
            let point = NSPoint(x: saved[0], y: saved[1])
            if NSScreen.screens.contains(where: { $0.frame.intersects(NSRect(origin: point, size: size)) }) {
                return NSRect(origin: point, size: size)
            }
        }
        let visible = (NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900))
        return NSRect(x: visible.maxX - size.width - 24, y: visible.minY + 32, width: size.width, height: size.height)
    }

    private func savePosition(_ point: NSPoint) {
        defaults.set([Double(point.x), Double(point.y)], forKey: positionKey)
    }
}

/// Window movement must use screen coordinates: a gesture in this view's moving
/// local coordinate space feeds the window movement back into its own translation.
/// Keep this host alive as the observed model changes, including during a drag.
@MainActor
private final class FloatingDuckHostingView<Content: View>: NSHostingView<Content> {
    var onClick: (() -> Void)?
    var onDragEnded: (() -> Void)?
    var onDragMoved: ((Double) -> Void)?
    var onDragReleased: (() -> Void)?
    var onDropTarget: ((Bool) -> Void)?
    var onDrop: (([DuckDropAttachments.Dropped]) -> Void)?
    private var lastDragX: CGFloat?
    private var mouseDownPoint: NSPoint?
    private var windowOrigin: NSPoint?
    private var isDragging = false

    override var mouseDownCanMoveWindow: Bool { false }

    // MARK: Drop (27.11): files and images dragged from Finder or another app.

    required init(rootView: Content) {
        super.init(rootView: rootView)
        registerForDraggedTypes([.fileURL])
    }

    @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    @MainActor required init() { fatalError() }

    private func dropped(from sender: NSDraggingInfo) -> [DuckDropAttachments.Dropped] {
        let urls = sender.draggingPasteboard.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] ?? []
        return urls.map { url in
            var isDir: ObjCBool = false
            FileManager.default.fileExists(atPath: url.path, isDirectory: &isDir)
            return .init(url: url, isDirectory: isDir.boolValue)
        }
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        guard DuckDropAttachments.accepts(dropped(from: sender)) else { return [] }
        onDropTarget?(true)
        return .copy
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { .copy }
    override func draggingExited(_ sender: NSDraggingInfo?) { onDropTarget?(false) }
    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool { DuckDropAttachments.accepts(dropped(from: sender)) }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        let drops = dropped(from: sender)
        guard DuckDropAttachments.accepts(drops) else { onDropTarget?(false); return false }
        onDrop?(drops)
        return true
    }

    override func concludeDragOperation(_ sender: NSDraggingInfo?) { onDropTarget?(false) }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func hitTest(_ point: NSPoint) -> NSView? {
        // Keep SwiftUI's context menu and accessibility button. Only the primary
        // mouse sequence belongs to the window drag handler.
        if let event = NSApp.currentEvent, event.type == .leftMouseDown,
           !event.modifierFlags.contains(.control), super.hitTest(point) != nil {
            return self
        }
        return super.hitTest(point)
    }

    override func mouseDown(with event: NSEvent) {
        if event.modifierFlags.contains(.control) {
            super.mouseDown(with: event)
            return
        }
        guard let window else { return }
        mouseDownPoint = window.convertPoint(toScreen: event.locationInWindow)
        windowOrigin = window.frame.origin
        isDragging = false
    }

    override func mouseDragged(with event: NSEvent) {
        guard let start = mouseDownPoint, let origin = windowOrigin else {
            super.mouseDragged(with: event)
            return
        }
        // Absolute AppKit screen points work across displays, including screens
        // to the left of or below the primary display, without scale conversion.
        let cursor = NSEvent.mouseLocation
        let delta = NSPoint(x: cursor.x - start.x, y: cursor.y - start.y)
        if !isDragging {
            guard hypot(delta.x, delta.y) >= 4 else { return }
            isDragging = true
        }
        window?.setFrameOrigin(NSPoint(x: origin.x + delta.x, y: origin.y + delta.y))
        onDragMoved?(Double(delta.x - (lastDragX ?? delta.x)))
        lastDragX = delta.x
    }

    override func mouseUp(with event: NSEvent) {
        guard mouseDownPoint != nil else {
            super.mouseUp(with: event)
            return
        }
        let didDrag = isDragging
        mouseDownPoint = nil
        windowOrigin = nil
        isDragging = false
        lastDragX = nil
        if didDrag {
            onDragReleased?()
            onDragEnded?()
        } else if bounds.contains(convert(event.locationInWindow, from: nil)) {
            onClick?()
        }
    }
}

private struct FloatingDuckView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let controller: FloatingDuckController
    /// Timing and which sprite live in `DuckMachine` (SqueakMacCore); this view only animates what it says.
    @State private var machine = DuckMachine()
    /// A hop is playing: the timeline only runs for that second.
    @State private var hopping = false
    /// A pointer reaction is mid-flight (or a drag is held): the timeline runs until `DuckInteraction.busyUntil`.
    @State private var reacting = false

    /// The daemon's mood word (`/state.deskGlance.mood`); offline when the daemon cannot be reached at all.
    private var mood: DeskMood { DuckMachine.effectiveMood(model.deskGlance, connected: model.isConnected) }
    private var needsYou: Int { model.deskGlance?.needsYou.count ?? 0 }
    private struct Feed: Hashable { var mood: DeskMood; var count: Int }

    var body: some View {
        Button {
            controller.activate()
        } label: {
            TimelineView(.animation(minimumInterval: 1.0 / 30, paused: !animating)) { context in
                duck(at: context.date)
            }
            .frame(width: 88, height: 88)
            .contentShape(Rectangle())
        }
        .buttonStyle(.squeakPlain)
        .help("Click to open the desk view. Drop a file on the duck to attach it. Drag to move the duck.")
        .accessibilityLabel(accessibilityLabel)
        .task(id: Feed(mood: mood, count: needsYou)) { await follow() }
        .task(id: controller.interaction.revision) { await settleReaction() }
        .onContinuousHover { phase in
            switch phase {
            case .active(let p): controller.hovered(offsetX: Double(p.x - 44))
            case .ended: controller.hoverEnded()
            }
        }
        .onChange(of: controller.seenCount) { machine.markSeen() }
        .squeakContextMenu {
            Button(controller.isEnabled ? "Hide Floating Duck" : "Show Floating Duck") { controller.toggle() }
            Divider()
            Button("Open Squeak") { model.showConversationWindow() }
            Button("Settings…") { model.openSettings() }
        }
    }

    /// Only moods that move need a timeline; a hop needs one just while it plays.
    private var animating: Bool {
        if reduceMotion { return false }
        if reacting { return true }
        switch mood {
        case .idle, .working, .finished: return true
        case .needsYou: return hopping
        case .asleep, .offline: return false
        }
    }

    /// Feeds the machine and plays each hop it schedules (arrival, then every 30 s until seen).
    private func follow() async {
        machine.update(mood: mood, needsYouCount: needsYou, now: Date())
        while !Task.isCancelled {
            if machine.takeHop(now: Date()), !reduceMotion {
                hopping = true
                try? await Task.sleep(for: .seconds(DuckMachine.hopDuration + 0.1))
                hopping = false
            }
            guard let next = machine.nextHop(now: Date()) else { return }
            try? await Task.sleep(for: .seconds(max(0.1, next.timeIntervalSinceNow)))
        }
    }

    /// Keeps the timeline running while a reaction plays, then lets it pause.
    private func settleReaction() async {
        guard let until = controller.interaction.busyUntil(now: Date()) else { reacting = false; return }
        reacting = true
        guard until != .distantFuture else { return }
        try? await Task.sleep(for: .seconds(max(0.01, until.timeIntervalSinceNow) + 0.05))
        if !Task.isCancelled { reacting = false }
    }

    private func duck(at date: Date) -> some View {
        let pose = machine.pose(now: date, reduceMotion: reduceMotion)
        let frame = DuckMotion.frame(
            pose.motion, t: date.timeIntervalSinceReferenceDate, glyphTime: TideMotion.clock(date),
            sinceHop: machine.hopStartedAt.map { date.timeIntervalSince($0) }, blinks: pose.blinks)
            .adding(controller.interaction.frame(now: date, reduceMotion: reduceMotion))
        return ZStack {
            // One sprite at a time; a change cross-fades (the whole of Reduce Motion).
            sprite(pose.sprite, frame: frame, dimmed: pose.dimmed)
                .id(pose.sprite)
                .transition(.opacity)
            if controller.dropTargeted { DropRing().transition(.opacity) }
            if let badge = pose.badge { Badge(count: badge) }
        }
        .animation(Motion.standard, value: pose.sprite)
        .animation(Motion.quick, value: controller.dropTargeted)
    }

    @ViewBuilder
    private func sprite(_ sprite: DuckMoodSprite, frame: DuckFrame, dimmed: Bool) -> some View {
        Group {
            if let image = BrandAssets.moodImage(sprite.rawValue) {
                Image(nsImage: image).resizable().interpolation(.high).scaledToFit()
            } else {
                DuckMark(width: 80)
            }
        }
        .frame(width: 80, height: 80)
        .overlay(alignment: .topLeading) {
            // Blink: the mock's lid, an eye-sized ellipse in the duck's own yellow, shut over the eye.
            if frame.blink > 0 {
                Ellipse().fill(Color(red: 1, green: 0.824, blue: 0.169))
                    .frame(width: 80 * 0.076, height: 80 * 0.048)
                    .scaleEffect(y: frame.blink)
                    .offset(x: 80 * 0.616, y: 80 * 0.332)
            }
        }
        .saturation(dimmed ? 0 : 1)
        .brightness(dimmed ? -0.2 : 0)
        .opacity(dimmed ? 0.7 : 1)
        .overlay(alignment: .bottom) {
            ForEach(Array(frame.ripples.enumerated()), id: \.offset) { _, p in
                Ellipse().stroke(Theme.working, lineWidth: 2)
                    .frame(width: 80 * 0.76, height: 80 * 0.12)
                    .scaleEffect(0.6 + 0.65 * p)
                    .opacity(0.7 * (1 - p))
            }
        }
        .scaleEffect(x: frame.scaleX, y: frame.scaleY, anchor: UnitPoint(x: 0.5, y: 0.9))
        .rotationEffect(.degrees(frame.rotation), anchor: UnitPoint(x: 0.5, y: 0.9))
        .offset(x: frame.offsetX, y: frame.offsetY)
    }

    private var accessibilityLabel: String {
        let count = needsYou
        if count > 0 { return "Squeak duck; \(count) \(count == 1 ? "chat" : "chats") waiting for you. Open the desk view." }
        let working = model.deskGlance?.working.reduce(0) { $0 + $1.ducks.count } ?? 0
        return working > 0 ? "Squeak duck; \(working) \(working == 1 ? "chat" : "chats") working. Open the desk view." : "Squeak duck. Open the desk view."
    }
}

/// The dashed ring while a file is over the duck (mock `dropring`, in the duck's own yellow; still, so Reduce Motion needs no case).
private struct DropRing: View {
    var body: some View {
        Circle()
            .strokeBorder(Theme.duck, style: StrokeStyle(lineWidth: 2, dash: [5, 4]))
            .frame(width: 96, height: 96)
            .offset(y: 4)
            .accessibilityHidden(true)
    }
}

/// The needs-you count (mock: a `warning` capsule at the duck's top right, digits in the on-warning ink).
private struct Badge: View {
    let count: Int
    var body: some View {
        Text("\(count)")
            .font(.system(size: 11.5, weight: .bold).monospacedDigit())
            .foregroundStyle(Color(red: 0.094, green: 0.098, blue: 0.106))
            .padding(.horizontal, 6)
            .frame(minWidth: 20, minHeight: 20)
            .background(Theme.warning, in: Capsule())
            .overlay(Capsule().strokeBorder(.black.opacity(0.25), lineWidth: 2))
            .offset(x: 34, y: -34)
    }
}

extension BrandAssets {
    static func moodURL(_ name: String) -> URL? {
        if let resource = Bundle.main.resourceURL?.appendingPathComponent("brand/mood-sprites/\(name)"),
           FileManager.default.fileExists(atPath: resource.path) { return resource }
        var dir = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
        for _ in 0..<8 {
            let url = dir.appendingPathComponent("brand/mood-sprites/\(name)")
            if FileManager.default.fileExists(atPath: url.path) { return url }
            dir.deleteLastPathComponent()
        }
        return nil
    }
}
