import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

final class QuickPanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { onEscape?() }
}

@MainActor
final class QuickComposerController {
    static let shared = QuickComposerController()
    private var panel: QuickPanel?
    let state = QuickState()
    private var localMonitor: Any?
    private var globalMonitor: Any?
    private var spaceObserver: NSObjectProtocol?
    private var menuObservers: [NSObjectProtocol] = []
    private var menuTracking = false
    private var reopenTask: Task<Void, Never>?
    private var lastExplicitOpen = Date.distantPast
    /// A click that ends a menu is still on its way when tracking stops; it is not an outside click.
    private var ignoreClicksUntil = Date.distantPast

    func toggle() {
        if let panel, panel.isVisible { hide() } else { show() }
    }

    /// `target` is explicit (a chat opened on purpose): its Duck is who the message goes to, with that chat's latest reply
    /// above the field. Without one, an open composer keeps its Duck and a closed one picks a default, compact.
    func show(target: SessionKey? = nil, fromPopup: Bool = false) {
        HeresayBridge.screen("Quick composer")
        present(target: target, anchor: nil, fromNotification: false, fromPopup: fromPopup)
    }

    /// A clicked notification: its chat, and the reply this very event was about. It cancels a
    /// pending generic reopen and is not undone by one that fires late.
    func show(notification open: PendingNotificationOpen) {
        reopenTask?.cancel()
        lastExplicitOpen = Date()
        present(target: open.key, anchor: open.anchor, fromNotification: open.fromNotification, fromPopup: false)
    }

    /// The activation that follows a Spotlight/Finder/Dock reopen, and that a clicked notification also
    /// causes, arrives either side of the notification response. Waiting a moment lets an explicit
    /// notification open win; otherwise the click opens the conversation window.
    func scheduleReopen() {
        reopenTask?.cancel()
        reopenTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(350))
            guard !Task.isCancelled, let self else { return }
            guard Date().timeIntervalSince(lastExplicitOpen) > 2, panel?.isVisible != true else { return }
            // A window opened during the wait (Open Squeak, New Chat, Settings) owns the screen now.
            guard !NSApp.windows.contains(where: ActivationPolicyController.isAppWindow) else { return }
            AppModel.shared.showConversationWindow()
        }
    }

    private func present(target: SessionKey?, anchor: NotificationAnchor?, fromNotification: Bool, fromPopup: Bool) {
        // Any explicit open supersedes a generic reopen still waiting: a close right after it must not bring it back.
        if target != nil { reopenTask?.cancel() }
        let model = AppModel.shared
        model.dismissMenuBar?()
        let front = QuickContextProbe.front()
        if panel?.isVisible == true {
            // Same chat and event already showing: nothing to reset. Anything else retargets, with the draft kept.
            if let target, target != state.target || anchor?.eventId != state.context.anchor?.eventId || !state.context.isVisible {
                state.stashDraft()
                state.prepare(model: model, explicit: target)
                state.context.load(key: target, anchor: anchor, fromNotification: fromNotification, model: model)
            }
        } else {
            state.prepare(model: model, explicit: target)
            if let target { state.context.load(key: target, anchor: anchor, fromNotification: fromNotification, model: model) }
            offerContext(front)
        }
        if panel == nil {
            let p = QuickPanel(
                contentRect: NSRect(x: 0, y: 0, width: QuickComposerView.windowWidth, height: 200),
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered, defer: false
            )
            p.isOpaque = false
            p.backgroundColor = .clear
            // The glass draws its own depth (`DeskGlass`): a window shadow would outline the panel's square frame.
            p.hasShadow = false
            p.isMovableByWindowBackground = true
            p.level = .floating
            p.hidesOnDeactivate = false
            p.isReleasedWhenClosed = false
            // Opens on the desktop you are on (or beside a full-screen app) and stays there: a Space
            // swipe closes it rather than carrying it along.
            p.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            p.onEscape = { [weak self] in self?.hide() }
            let host = NSHostingView(rootView: QuickComposerView(close: { [weak self] in self?.hide() }, resize: { [weak self] h in self?.resize(to: h) })
                .environment(model).environment(PondsModel.shared).environment(ArtifactsStore.shared).environment(HistoryModel.shared).environment(PondRoomStore.shared).environment(model.settings).environment(model.updates).environment(model.voice).environment(state))
            host.sizingOptions = []
            p.contentView = host
            panel = p
        }
        guard let panel else { return }
        let wasVisible = panel.isVisible
        if !wasVisible { position(panel) }
        state.screenHeight = (panel.screen ?? NSScreen.main)?.visibleFrame.height ?? 900
        state.focus += 1
        panel.makeKeyAndOrderFront(nil)
        if !wasVisible {
            // The spring entrance runs once the panel is on screen.
            DispatchQueue.main.async { [state] in state.presented = true }
        }
        installDismissObservers()
        AppLog.info("quick composer shown")
    }

    /// What the front app shows is offered as chips, never attached: read once per open, off the main thread.
    private func offerContext(_ front: QuickContextProbe.Front?) {
        state.offers = [.screenshot]
        let epoch = state.epoch
        Task { [state] in
            let seen = await QuickContextProbe.seen(front)
            guard state.epoch == epoch else { return }
            state.offers = QuickContextOffers.make(seen)
        }
    }

    /// The screenshot offer: the panel steps aside while the person frames the area with the system's capture, then returns
    /// with the picture in the tray. Nothing is taken until the button is pressed.
    func captureScreenshot() {
        guard let panel, panel.isVisible else { return }
        let epoch = state.epoch
        panel.orderOut(nil)
        Task { [state] in
            let data = await QuickContextProbe.screenshot()
            guard state.epoch == epoch else { return }
            panel.makeKeyAndOrderFront(nil)
            if let data { state.composer.tray.addImages([.data(data)], name: "Screenshot") }
            state.focus += 1
        }
    }

    /// Only hides: the text is kept for its Duck, and nothing is sent or cancelled.
    func hide() {
        guard panel?.isVisible == true else { return }
        removeDismissObservers()
        state.stashDraft()
        state.presented = false
        state.composer.sentTo = nil
        state.epoch += 1
        state.context.clear()
        panel?.orderOut(nil)
        AppLog.info("quick composer hidden")
    }

    // MARK: Dismissal

    /// A nonactivating panel gets no reliable resign-key when you click elsewhere, so a click
    /// outside is read from mouse monitors (global for other apps, local for this app's own windows)
    /// and a Space swipe from the workspace. All are removed on every hide and replaced on show.
    private func installDismissObservers() {
        removeDismissObservers()
        ignoreClicksUntil = .distantPast // a fresh open owes nothing to the last menu's grace
        let clicks: NSEvent.EventTypeMask = [.leftMouseDown, .rightMouseDown, .otherMouseDown]
        localMonitor = NSEvent.addLocalMonitorForEvents(matching: clicks) { [weak self] event in
            MainActor.assumeIsolated { self?.handleLocalClick(in: event.window) }
            return event // never swallowed: the click still reaches what was clicked
        }
        globalMonitor = NSEvent.addGlobalMonitorForEvents(matching: clicks) { [weak self] _ in
            MainActor.assumeIsolated { self?.dismissForOutsideClick() }
        }
        spaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
            forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated { self?.hide() }
        }
        // Native text-editing menus still own their clicks while they track.
        let nc = NotificationCenter.default
        menuObservers = [
            nc.addObserver(forName: NSMenu.didBeginTrackingNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.menuTracking = true }
            },
            nc.addObserver(forName: NSMenu.didEndTrackingNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.menuTracking = false
                    self?.ignoreClicksUntil = Date().addingTimeInterval(0.3)
                }
            },
        ]
    }

    private func removeDismissObservers() {
        if let localMonitor { NSEvent.removeMonitor(localMonitor) }
        if let globalMonitor { NSEvent.removeMonitor(globalMonitor) }
        if let spaceObserver { NSWorkspace.shared.notificationCenter.removeObserver(spaceObserver) }
        menuObservers.forEach(NotificationCenter.default.removeObserver)
        localMonitor = nil; globalMonitor = nil; spaceObserver = nil; menuObservers = []
        menuTracking = false
    }

    private func handleLocalClick(in window: NSWindow?) {
        if let window {
            // The panel, its popovers, and menu windows (which float above everything) are not outside.
            if window === panel || window.parent === panel || window.level.rawValue >= NSWindow.Level.popUpMenu.rawValue || SqueakMenuWindows.contains(window) { return }
        }
        dismissForOutsideClick()
    }

    private func dismissForOutsideClick() {
        guard panel?.isVisible == true, !menuTracking, Date() >= ignoreClicksUntil else { return }
        hide()
    }

    /// On the screen the pointer is on, a little above the middle, as `center()` would but not
    /// always on the main display.
    private func position(_ panel: NSPanel) {
        let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        guard let v = screen?.visibleFrame else { return panel.center() }
        var f = panel.frame
        f.origin.x = v.midX - f.width / 2
        f.origin.y = v.minY + (v.height - f.height) * 0.62
        panel.setFrame(f, display: false)
    }

    /// Grows downward: the top edge stays where the user sees it. Never taller than its screen, and
    /// moved back inside it, so the field and Send stay reachable however long the context is.
    private func resize(to height: CGFloat) {
        guard let panel else { return }
        let visible = (panel.screen ?? NSScreen.main)?.visibleFrame
        let h = visible.map { min(height, $0.height - 16) } ?? height
        var f = panel.frame
        guard abs(f.height - h) > 0.5 else { return clamp(panel) }
        f.origin.y += f.height - h
        f.size.height = h
        panel.setFrame(f, display: true)
        clamp(panel)
    }

    private func clamp(_ panel: NSPanel) {
        guard let v = (panel.screen ?? NSScreen.main)?.visibleFrame else { return }
        var f = panel.frame
        let y = min(max(f.origin.y, v.minY + 8), v.maxY - 8 - f.height)
        guard abs(y - f.origin.y) > 0.5 else { return }
        f.origin.y = y
        panel.setFrame(f, display: true)
    }
}

/// What the Quick message holds between shows: the composer's own words, tray, chips and pick (`ItemComposerModel`), the
/// reply a notification is about, what the front app offered, and the one unsent draft that survives a relaunch.
@MainActor @Observable
final class QuickState {
    /// The chat a notification (or an explicit open) is about; its Duck is who the message goes to by default.
    var target: SessionKey?
    var focus = 0
    /// Bumped on every show and hide: an async read that finishes under an older one must not touch this composer.
    var epoch = 0
    /// The panel is on screen and has sprung open (`DeskGlass`); the desktop page and captures draw it at once.
    var presented = true
    let composer = ItemComposerModel()
    /// What the front app showed when the panel opened, as offers (`QuickContextOffers`); nothing is attached until clicked.
    var offers: [QuickContextOffer] = [.screenshot]
    /// The reply the panel shows above its field, for an explicit target or a clicked notification.
    let context = QuickContextModel()
    /// Height of the screen the panel is on, so long context leaves room for the field.
    var screenHeight: CGFloat = 900

    var text: String {
        get { composer.text }
        set { composer.text = newValue }
    }

    private var drafts = ComposerDrafts() { didSet { persistDrafts() } }
    /// Unsent quick-composer text survives a relaunch (an update): its own encrypted file, written as the text changes.
    @ObservationIgnored private let draftStore: DraftStore? = {
        guard Bundled.isApp else { return nil }
        let dir = EncryptedCache.defaultDirectory.appending(path: "Quick Drafts")
        return DraftStore(cache: EncryptedCache(configuration: .init(directory: dir, keyAccount: "quick-drafts-key", sizeCap: 1024 * 1024), keyStore: FileKeyStore(directory: dir)))
    }()
    @ObservationIgnored private var savedDrafts: [SessionKey: String] = [:]

    private func persistDrafts() {
        guard let draftStore else { return }
        let change = DraftSync.changes(old: savedDrafts, new: drafts.entries)
        guard !change.save.isEmpty || !change.clear.isEmpty else { return }
        savedDrafts = drafts.entries
        Task { for (k, v) in change.save { try? await draftStore.save(v, for: k) }; for k in change.clear { try? await draftStore.clear(for: k) } }
    }

    /// Stashes what is typed and returns the write that makes the file match; the caller waits for it (`DraftFlush`).
    func quitWrite() -> (@Sendable () async -> Void)? {
        stashDraft()
        guard let draftStore else { return nil }
        let entries = drafts.entries
        savedDrafts = entries
        return { await DraftFlush.reconcile(draftStore, to: entries) }
    }

    /// Reads what an earlier run left; the text shows when the panel next opens.
    func restoreDrafts() {
        guard let draftStore else { return }
        Task { @MainActor in
            guard let saved = try? await draftStore.all(), !saved.isEmpty else { return }
            savedDrafts = saved
            if drafts.entries.isEmpty { drafts = ComposerDrafts(entries: saved) }
        }
    }

    /// A show: words typed before stay (or an earlier run's draft returns), who it goes to starts from the default again,
    /// and nothing the last open attached carries over.
    func prepare(model: AppModel, explicit: SessionKey? = nil) {
        epoch += 1
        context.clear()
        target = explicit
        composer.picked = nil
        composer.replaceChips([])
        offers = [.screenshot]
        if composer.text.isEmpty { composer.text = drafts.text(for: nil) }
    }

    func stashDraft() { drafts.stash(composer.text, for: nil) }
}

/// The Quick message (DESIGN.md §8.5, spec 27.8-27.10): the shared `ItemComposer` (`host: .floating`, `chromeless`) on a
/// centred desk-glass panel. "To Poppy · StuTalk" is who it goes to across every Pond (`QuickMessageTargeting`), typing @
/// switches it, the front app's selection, window and a screenshot are offered as chips, and one ring in the Pond's accent
/// goes round the glass (gently moving only while dictating). Everything it decides is in SqueakMacCore; this draws it.
struct QuickComposerView: View {
    var close: () -> Void
    var resize: (CGFloat) -> Void = { _ in }
    var embedded = false
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var rooms
    @Environment(QuickState.self) private var state
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    static let width: CGFloat = 600
    /// Room around the panel for its soft shadow.
    static let margin: CGFloat = 48
    static var windowWidth: CGFloat { width + margin * 2 }

    /// A Pond with a Duck list on this Mac: its directory key (the person's verdicts, its accent) and its project id (the roster).
    private struct LocalPond { var key: String; var projectId: String; var name: String }

    private var localPonds: [LocalPond] {
        (pondsModel.directory?.ponds ?? []).filter { !$0.hidden }.compactMap { pond in
            guard let project = pondsModel.native(key: pond.id), !project.id.isEmpty else { return nil }
            return LocalPond(key: pond.id, projectId: project.id, name: pondsModel.name(key: pond.id))
        }
    }

    private var roomPonds: [QuickMessagePond] { localPonds.map { QuickMessagePond(id: $0.projectId, name: $0.name) } }

    private func session(of duck: PondDuck) -> HostSession? {
        model.allSessions.first { $0.duckId == duck.id || NativeAdapter.nativeId($0) == duck.currentSessionId }
    }

    private func ducks(in ponds: [LocalPond]) -> [ItemComposerDuck] {
        ponds.flatMap { pond in
            RoomRosterStore.shared.model(for: pond.projectId).list.map { duck in
                ItemComposerDuck(duck, pondId: pond.projectId, pondName: pond.name, chatTakesMessages: session(of: duck).map(ChatsRules.canSend) ?? false)
            }
        }
    }

    var body: some View {
        let ponds = localPonds
        let all = ducks(in: ponds)
        let explicit = state.target.flatMap { model.session($0)?.duckId }
        let last = model.lastUsed.flatMap { model.session($0)?.duckId }
        let target = QuickMessageTargeting.resolve(
            ducks: all, ponds: ponds.map { QuickMessagePond(id: $0.projectId, name: $0.name) }, picked: state.composer.picked,
            explicit: explicit, lastTalkedTo: last)
        let pond = target.flatMap { t in ponds.first { $0.projectId == t.pondId } }
        VStack(spacing: 0) {
            panel(target: target, pond: pond, ducks: all)
                .deskGlass(depth: !embedded)
                .overlay { if !embedded { ring(pondKey: pond?.key) } }
                .deskGlassOpen(embedded || state.presented, anchor: .center)
                .padding(.horizontal, embedded ? 0 : Self.margin)
                .padding(.top, embedded ? 0 : 28)
                .padding(.bottom, embedded ? 0 : 40)
        }
        .frame(width: embedded ? nil : Self.windowWidth)
        .background(GeometryReader { Color.clear.preference(key: QuickHeightKey.self, value: $0.size.height) })
        .onPreferenceChange(QuickHeightKey.self) { resize($0) }
        // Follows the panel to another display, so the context's room is the screen it is on.
        .background(ScreenHeightReader { if let h = $0 { state.screenHeight = h } })
        // Each show reads every Pond's Ducks again at once, so the list is current when it opens.
        .task(id: state.epoch) {
            for pond in ponds { await RoomRosterStore.shared.model(for: pond.projectId).refresh(host: model.nativeHost) }
        }
        // The line after a send fades after two seconds; the panel goes with it unless more is being written.
        .onChange(of: state.composer.sentTo) { old, new in
            if old != nil, new == nil, state.composer.text.isEmpty, !embedded { close() }
        }
    }

    @ViewBuilder private func panel(target: ItemComposerTarget?, pond: LocalPond?, ducks: [ItemComposerDuck]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if state.context.isVisible, let key = state.context.key {
                QuickContextView(
                    context: state.context, session: model.session(key), key: key,
                    maxHeight: QuickLayout.contextLimit(screenHeight: state.screenHeight, fieldHeight: QuickLayout.maxFieldHeight), close: close)
                    .padding(.horizontal, 18).padding(.top, 14)
                // A hairline between reading and writing, not a box around either.
                Rectangle().fill(Theme.line).frame(height: 1).padding(.top, 10)
            }
            if let target, let pond {
                ItemComposer(
                    host: .floating, model: state.composer, target: target, can: pondsModel.chrome(key: pond.key).can,
                    choices: QuickMessageTargeting.choices(ducks: ducks),
                    progress: ItemComposerProgress.quickSent(
                        duck: ducks.first { $0.id == state.composer.sentTo }, sentTo: state.composer.sentTo, ponds: roomPonds),
                    pondName: pond.name, onSend: send, onSendAndOpen: send, onOpenChat: openChat,
                    onNewDuck: { close(); NewChatController.shared.show() },
                    chromeless: !embedded, offers: state.offers,
                    rooms: QuickMessageTargeting.roomChoices(ponds: roomPonds, can: { id in
                        localPonds.first { $0.projectId == id }.map { pondsModel.chrome(key: $0.key).can } ?? PondCan()
                    }), onScreenshot: { QuickComposerController.shared.captureScreenshot() },
                    onEscape: close, focusSignal: state.focus
                )
                .padding(.horizontal, 4)
            } else {
                Text(model.isConnected ? "There is no Pond to message yet." : "Squeak can't reach its service, so there is no one to message. Open Squeak for the fix.")
                    .font(Typo.body).foregroundStyle(Theme.muted)
                    .frame(maxWidth: .infinity, minHeight: 56, alignment: .leading).padding(.horizontal, 20)
            }
        }
    }

    /// Sends the message where the daemon's verdicts say, and the panel never decides more than that.
    private func send(_ message: ItemComposerSend) -> String? {
        let problem = ItemComposerDelivery.send(message, model: model, rooms: rooms)
        if problem == nil {
            model.tips.noteComposerUse()
            // A reply that follows within seconds shows in the floating duck's bubble (27.11).
            if let session = message.target?.sessionId { FloatingDuckController.shared.noteQuickSend(key: session) }
            if message.opensChat { close() }
        }
        return problem
    }

    private func openChat(_ duck: ItemComposerDuck) {
        ItemComposerDelivery.openChat(duck, model: model)
        close()
    }

    /// The one accent ring: the Pond's accent, calm at rest; while dictating a soft highlight travels round it. Reduce Motion
    /// keeps it still.
    @ViewBuilder private func ring(pondKey: String?) -> some View {
        let shape = RoundedRectangle(cornerRadius: DeskGlassStyle.panelRadius, style: .continuous)
        let colour = PondColour.focusRing(pondKey)
        Group {
            if QuickMessageRing.moves(dictating: state.composer.dictating, reduceMotion: reduceMotion) {
                TimelineView(.animation(minimumInterval: 1.0 / 30)) { context in
                    let turn = context.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 6) / 6 * 360
                    shape.strokeBorder(
                        AngularGradient(colors: [colour.opacity(0.4), colour, colour.opacity(0.4)], center: .center, angle: .degrees(turn)),
                        lineWidth: 1.5)
                }
            } else {
                shape.strokeBorder(colour, lineWidth: 1.5)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

private struct QuickHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
