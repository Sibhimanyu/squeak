import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

final class QuickPanel: NSPanel {
    var onEscape: (() -> Void)?
    override var canBecomeKey: Bool { true }
    override func cancelOperation(_ sender: Any?) { onEscape?() }
}

/// The quick-send popup's window (double-tap Control, a clicked Squeak notification, the menu's "Quick message"): one opaque panel in the
/// top third of the screen you are on. It sends only to a Pond's Room (`QuickSendRouting`, Core).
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
    private var closeTask: Task<Void, Never>?
    private var lastExplicitOpen = Date.distantPast
    /// A click that ends a menu is still on its way when tracking stops; it is not an outside click.
    private var ignoreClicksUntil = Date.distantPast
    /// How long a confirmation waits before the popup closes.
    static let confirmationSeconds = 1.5

    func toggle() {
        if let panel, panel.isVisible { hide() } else { show() }
    }

    /// `target` is an explicit chat (opened on purpose): its Pond is where the message goes.
    func show(target: SessionKey? = nil, fromPopup: Bool = false) {
        HeresayBridge.screen("Quick composer")
        present(open: target.map { PendingNotificationOpen(key: $0, fromNotification: false) }, fromPopup: fromPopup)
    }

    /// A clicked notification: its Task's card, answerable here, with the composer ready to reply to that Duck. It cancels a pending
    /// generic reopen and is not undone by one that fires late.
    func show(notification open: PendingNotificationOpen) {
        reopenTask?.cancel()
        lastExplicitOpen = Date()
        present(open: open, fromPopup: false)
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

    private func present(open: PendingNotificationOpen?, fromPopup: Bool) {
        if open != nil { reopenTask?.cancel() }
        closeTask?.cancel()
        let model = AppModel.shared
        model.dismissMenuBar?()
        let front = QuickScreenCapture.front()
        if panel?.isVisible == true, open == nil {
            // Already showing: nothing to reset.
        } else {
            state.prepare(model: model, explicit: open?.key, work: open?.work)
            state.front = front
        }
        if panel == nil {
            let p = QuickPanel(
                contentRect: NSRect(x: 0, y: 0, width: QuickSendMetrics.windowWidth, height: 200),
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered, defer: false
            )
            p.isOpaque = false
            p.backgroundColor = .clear
            // The surface draws its own soft shadow: a window shadow would outline the panel's square frame.
            p.hasShadow = false
            p.isMovableByWindowBackground = true
            p.level = .floating
            p.hidesOnDeactivate = false
            p.isReleasedWhenClosed = false
            // Opens on the desktop you are on (or beside a full-screen app) and stays there: a Space
            // swipe closes it rather than carrying it along.
            p.collectionBehavior = [.moveToActiveSpace, .fullScreenAuxiliary]
            p.onEscape = { [weak self] in self?.escape() }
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
        installDismissObservers()
        AppLog.info("quick composer shown")
    }

    /// Esc closes the Pond list first, then the popup.
    private func escape() {
        if state.pondPickerOpen { state.pondPickerOpen = false; state.focus += 1; return }
        hide()
    }

    /// Only hides: the text is kept, and nothing is sent or cancelled.
    func hide() {
        guard panel?.isVisible == true else { return }
        removeDismissObservers()
        closeTask?.cancel()
        state.stashDraft()
        state.epoch += 1
        state.sent = nil
        state.pondPickerOpen = false
        panel?.orderOut(nil)
        AppLog.info("quick composer hidden")
    }

    /// Closes after the confirmation has been read.
    func closeSoon() {
        closeTask?.cancel()
        withAnimation(.linear(duration: Self.confirmationSeconds)) { state.drainFraction = 0 }
        closeTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.confirmationSeconds))
            guard !Task.isCancelled else { return }
            self?.hide()
        }
    }

    /// "Attach screen": the popup steps aside only for an area pick, then returns with the picture as a chip, or with a plain sentence
    /// when macOS would not give one (Screen Recording off, no window behind).
    func attachScreen(region: Bool) {
        guard let panel, panel.isVisible, !state.capturing else { return }
        let epoch = state.epoch
        let front = state.front
        state.capturing = true
        state.attachments.clearError()
        if region { panel.orderOut(nil) }
        Task { [state] in
            let result = await QuickScreenCapture.capture(front: front, region: region)
            guard state.epoch == epoch else { return }
            state.capturing = false
            state.attachments.add(result)
            if region { panel.makeKeyAndOrderFront(nil) }
            state.focus += 1
        }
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
        guard panel?.isVisible == true, !menuTracking, !state.capturing, Date() >= ignoreClicksUntil else { return }
        hide()
    }

    /// The card's top sits about a fifth of the way down the screen the pointer is on (the mock's top third).
    private func position(_ panel: NSPanel) {
        let screen = NSScreen.screens.first { $0.frame.contains(NSEvent.mouseLocation) } ?? NSScreen.main
        guard let v = screen?.visibleFrame else { return panel.center() }
        var f = panel.frame
        f.origin.x = v.midX - f.width / 2
        f.origin.y = v.maxY - v.height * 0.16 - f.height
        panel.setFrame(f, display: false)
    }

    /// Grows downward: the top edge stays where the user sees it. Never taller than its screen, and
    /// moved back inside it, so the field and Send stay reachable however long the card is.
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

/// What the popup holds between shows: the words, the attachments, the Pond it goes to and what a clicked notification is about. The one
/// unsent draft survives a relaunch.
@MainActor @Observable
final class QuickState {
    struct Sent: Equatable {
        var pondName: String
        var tint: Color
        var icon: NSImage?
        var line: String?
    }

    /// The chat an explicit open (or a notification) is about; its Pond is where the message starts.
    var target: SessionKey?
    var focus = 0
    /// Bumped on every show and hide: an async read that finishes under an older one must not touch this popup.
    var epoch = 0
    var text = ""
    var caret = 0
    var attachments = QuickSendAttachments()
    var capturing = false
    var front: QuickScreenCapture.Front?
    /// The one sentence under the field for a send that did not go.
    var sendError: String?
    var sending = false
    var sent: Sent?
    /// 1 when the confirmation appears, drained to 0 while it waits to close.
    var drainFraction = 1.0
    var screenHeight: CGFloat = 900

    // The Pond
    var ponds: [QuickSendInputs.Pond] = []
    var pondId: String?
    var pondPickerOpen = false { didSet { if pondPickerOpen { pondQuery = ""; refreshPondRows() } } }
    var pondQuery = "" { didSet { refreshPondRows() } }
    var pondRows: [QuickSendPondList.Row] = []
    var pondHighlight: String?
    /// A still draws the search words rather than a live field.
    var pondQueryStatic = false
    var tint: (String) -> Color = { id in PondColour.tint(PondsModel.shared.key(forProject: id)) }
    var icon: (String, String) -> NSImage? = { id, name in PondIcons.shared.icon(projectId: id, name: name) }

    // The @ list
    var mentionables = QuickSendInputs.Mentionables()
    var mentionRows: [QuickSendMentions.Row] = []
    var mentionIndex = 0
    /// Where the typed "@" sits in the surface (x, and the bottom of its line), for the list to open under.
    var mentionAt = CGPoint(x: 18, y: 56)
    @ObservationIgnored var mentionDismissed: NSRange?
    @ObservationIgnored var now: () -> Date = { Date() }

    // The clicked notification's Task
    var taskRef: NotificationWorkRef?
    var taskCard: WorkCard?
    @ObservationIgnored var me: String?

    struct TaskHeader: Equatable {
        var duckName: String
        var sessionId: String
        var colourSeed: String?
        var subtitle: String
    }

    var hasTask: Bool { taskRef != nil }
    var taskPhase: QuickSendTask.Phase { taskRef.map { QuickSendTask.phase(taskCard, kind: $0.kind, me: me) } ?? .loading }
    var taskNeedsYou: Bool { taskPhase == .question || taskPhase == .approval }
    var task: TaskHeader? {
        guard let card = taskCard else { return nil }
        return TaskHeader(duckName: card.duck.name, sessionId: card.duck.sessionId, colourSeed: card.duck.colourSeed, subtitle: QuickSendTask.subtitle(card, phase: taskPhase))
    }

    var pondName: String { ponds.first { $0.id == pondId }?.name ?? "" }
    var pondTint: Color { pondId.map(tint) ?? Theme.selectedStrong }
    var pondIcon: NSImage? { pondId.flatMap { id in icon(id, pondName) } }
    var canSend: Bool { pondId != nil && !sending && attachments.canSend(text: text) }
    var notice: String? { sendError ?? attachments.error }

    /// Room the window keeps under the surface while a list hangs below it.
    var listOverhang: CGFloat {
        if pondPickerOpen { return CGFloat(max(pondRows.count, 1)) * 34 + 60 }
        if !mentionRows.isEmpty {
            // The list sits over the text area (see `QuickSendSurface.lists`); only what passes the footer needs window room.
            let surface = 38 + CGFloat(QuickSendMetrics.fieldMinLines(listOpen: true)) * 22 + 52 + QuickSendMetrics.footerHeight
            return max(0, mentionAt.y + 6 + mentionListHeight - surface)
        }
        return 0
    }

    /// The @ list's height: 34 per row, 6 padding either side, and the rule between Ducks and people.
    var mentionListHeight: CGFloat {
        let sep: CGFloat = mentionRows.contains { $0.kind == .duck } && mentionRows.contains { $0.kind == .member } ? 11 : 0
        return CGFloat(mentionRows.count) * 34 + 12 + sep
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

    /// Reads what an earlier run left; the text shows when the popup next opens.
    func restoreDrafts() {
        guard let draftStore else { return }
        Task { @MainActor in
            guard let saved = try? await draftStore.all(), !saved.isEmpty else { return }
            savedDrafts = saved
            if drafts.entries.isEmpty { drafts = ComposerDrafts(entries: saved) }
        }
    }

    /// A show: words typed before stay (or an earlier run's draft returns), nothing the last open attached carries over, and a
    /// clicked notification's Task is what the popup is about (its composer starts as "@Duck " once the card is known).
    func prepare(model: AppModel, explicit: SessionKey? = nil, work: NotificationWorkRef? = nil) {
        epoch += 1
        target = explicit
        attachments = QuickSendAttachments()
        capturing = false
        sendError = nil
        sending = false
        sent = nil
        drainFraction = 1
        pondPickerOpen = false
        mentionRows = []
        mentionIndex = 0
        mentionDismissed = nil
        taskRef = work
        taskCard = nil
        me = PondsModel.shared.myName
        if work == nil, text.isEmpty { text = drafts.text(for: nil) }
        // A clicked notification starts a reply: the words typed before wait in the draft.
        if work != nil { stashDraft(); text = "" }
    }

    func stashDraft() { drafts.stash(text, for: nil) }

    /// Picked or dropped files become file chips (each with its size and an x); one that cannot be read says so under the field.
    func attach(urls: [URL]) {
        for url in urls {
            guard let data = try? Data(contentsOf: url) else { attachments.reportUnreadable(url.lastPathComponent); continue }
            attachments.addFile(name: url.lastPathComponent, data: data)
        }
    }

    func refreshPondRows() {
        pondRows = QuickSendPondList.rows(ponds, query: pondQuery, now: now())
        if pondHighlight == nil || !pondRows.contains(where: { $0.id == pondHighlight }) { pondHighlight = pondRows.first?.id }
    }

    /// The `@word` under the caret and the rows for it.
    func refreshMentions(ducks: [String: Work.DuckView]) {
        guard let active = QuickSendMentions.active(in: text, caret: caret), active.range != mentionDismissed else {
            if QuickSendMentions.active(in: text, caret: caret) == nil { mentionDismissed = nil }
            mentionRows = []
            return
        }
        mentionRows = QuickSendMentions.rows(prefix: active.query, in: mentionables, ducks: ducks, now: now())
        mentionIndex = min(mentionIndex, max(mentionRows.count - 1, 0))
    }
}

/// The popup: the opaque surface (`QuickSendSurface`) with the live field, Pond list, @ list and (for a clicked notification) the
/// Task's card. Everything it decides is in SqueakMacCore (`QuickSendFlow.swift`); this wires it to the daemon.
struct QuickComposerView: View {
    var close: () -> Void
    var resize: (CGFloat) -> Void = { _ in }
    var embedded = false
    @Environment(AppModel.self) private var model
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var rooms
    @Environment(QuickState.self) private var state
    @State private var contentHeight: CGFloat = 0
    @State private var handle = ComposerFieldHandle()
    @State private var dictation = DictationController()

    static var width: CGFloat { QuickSendMetrics.width }
    static var margin: CGFloat { QuickSendMetrics.margin }
    static var windowWidth: CGFloat { QuickSendMetrics.windowWidth }

    private var work: WorkStore { WorkStore.shared }
    private var names: [String] { QuickSendMentions.names(state.mentionables) }

    var body: some View {
        let roomModel = state.taskRef.map { rooms.model(for: $0.pondId) }
        let card = state.taskRef.flatMap { ref in roomModel?.feed.jobs.first { $0.id == ref.taskId }?.card }
        VStack(spacing: 0) {
            QuickSendSurface(state: state, actions: actions(), taskSection: taskSection(card: card, room: roomModel)) { fieldView }
                .padding(.horizontal, embedded ? 0 : QuickSendMetrics.margin)
                .padding(.top, embedded ? 0 : 28)
                .padding(.bottom, embedded ? 0 : 40)
        }
        .frame(width: embedded ? nil : QuickSendMetrics.windowWidth)
        .background(GeometryReader { Color.clear.preference(key: QuickHeightKey.self, value: $0.size.height) })
        .onPreferenceChange(QuickHeightKey.self) { resize($0) }
        .task(id: state.epoch) { await load() }
        .onChange(of: card) { _, now in cardChanged(now) }
        .onChange(of: state.text) { refreshMentions() }
        .onChange(of: state.caret) { refreshMentions() }
        .onChange(of: state.pondId) { Task { await loadMentionables() } }
        .onChange(of: state.taskPhase) { _, phase in
            if case .acted = phase { QuickComposerController.shared.closeSoon() }
        }
        .onChange(of: state.focus) { handle.moveCaretToEnd() }
        .onAppear {
            // Dictation is the chat composer's: the words land in the field for review, nothing is sent.
            dictation.onText = { words in
                state.text = DictationState.append(words, to: state.text)
                state.focus += 1
            }
        }
        .onDisappear { dictation.cancel() }
    }

    // MARK: Field

    @ViewBuilder private var fieldView: some View {
        if dictation.state.showsMeter {
            DictationBar(dictation: dictation).frame(minHeight: 34).padding(.horizontal, 4)
        } else {
            ComposerField(
                text: Binding(get: { state.text }, set: { state.text = $0 }), sendKey: .returnSends, placeholder: placeholder,
                focusToken: state.focus, moveCaretToEndOnFocus: true,
                onSend: { send(open: false) }, onCommandReturn: { send(open: true) }, onEscape: { QuickComposerController.shared.hide() },
                onContentHeight: { contentHeight = $0 }, lineHeight: 22,
                onFiles: { attach($0) }, onCaret: { caret in
                    state.caret = caret
                    if let x = handle.caretPoint(in: embedded ? 0 : QuickSendMetrics.margin, top: embedded ? 0 : 28, utf16: caret) { state.mentionAt = x }
                },
                onPickerKey: pickerKey, mentionNames: names, handle: handle
            )
            .composerFieldFrame(contentHeight, minLines: QuickSendMetrics.fieldMinLines(listOpen: !state.mentionRows.isEmpty))
            .padding(.top, 2)
        }
    }

    private var placeholder: String {
        switch state.taskPhase {
        case .question, .approval: "Or reply to the \(state.pondName) Room\u{2026}"
        default: "Message the \(state.pondName) Room\u{2026}"
        }
    }

    private func pickerKey(_ key: ComposerPickerKey) -> Bool {
        guard !state.mentionRows.isEmpty else { return false }
        switch key {
        case .up: state.mentionIndex = (state.mentionIndex - 1 + state.mentionRows.count) % state.mentionRows.count
        case .down: state.mentionIndex = (state.mentionIndex + 1) % state.mentionRows.count
        case .accept: pick(state.mentionRows[min(state.mentionIndex, state.mentionRows.count - 1)])
        case .escape:
            state.mentionDismissed = QuickSendMentions.active(in: state.text, caret: state.caret)?.range
            state.mentionRows = []
        }
        return true
    }

    private func pick(_ row: QuickSendMentions.Row) {
        guard let active = QuickSendMentions.active(in: state.text, caret: state.caret) else { return }
        handle.replace(active.range, with: "@" + row.name + " ")
        state.mentionRows = []
        state.mentionIndex = 0
    }

    // MARK: Actions

    private func actions() -> QuickSendActions {
        QuickSendActions(
            send: { send(open: false) }, sendAndOpen: { send(open: true) }, openRoom: { openRoom() },
            attachScreen: { QuickComposerController.shared.attachScreen(region: $0) },
            attachFiles: { pickFiles() },
            remove: { state.attachments.remove($0) },
            togglePondPicker: { state.pondPickerOpen.toggle() },
            pickPond: { choose(pond: $0) },
            pickMention: { pick($0) },
            dictate: { dictation.toggle() })
    }

    private func choose(pond id: String) {
        state.pondId = id
        state.pondPickerOpen = false
        state.focus += 1
    }

    private func refreshMentions() { state.refreshMentions(ducks: work.ducks) }

    private func pickFiles() {
        let panel = NSOpenPanel()
        panel.allowsMultipleSelection = true
        panel.canChooseDirectories = false
        panel.begin { response in
            guard response == .OK else { return }
            Task { @MainActor in attach(panel.urls) }
        }
    }

    private func attach(_ urls: [URL]) { state.attach(urls: urls) }

    private func openRoom() {
        guard let id = state.pondId else { return }
        model.openRoom(projectId: id)
        close()
    }

    /// One post to the Pond's Room; an @mention in the words is the daemon's Room rule at work, never a send into a Duck's chat.
    private func send(open: Bool) {
        guard state.canSend, let post = QuickSendRouting.post(pondId: state.pondId, text: state.text, attachments: state.attachments) else { return }
        state.sending = true
        state.sendError = nil
        let names = names
        let host = model.nativeHost
        let pondName = state.pondName, tint = state.pondTint, icon = state.pondIcon
        Task {
            do {
                let receipt = try await QuickSendRouting.send(post, names: names, via: RoomClient(host: host))
                state.sending = false
                state.text = ""
                state.attachments.clear()
                state.stashDraft()
                UserDefaults.standard.set(receipt.pondId, forKey: QuickSendPrefs.lastPondKey)
                model.tips.noteComposerUse()
                if open { openRoom(); return }
                state.drainFraction = 1
                state.sent = QuickState.Sent(pondName: pondName, tint: tint, icon: icon, line: QuickSendRouting.mentionLine(receipt.mentioned))
                QuickComposerController.shared.closeSoon()
            } catch {
                state.sending = false
                state.sendError = RoomTasks.refusal(error)
            }
        }
    }

    // MARK: Loading

    private func load() async {
        let client = RoomClient(host: model.nativeHost)
        if state.ponds.isEmpty { state.ponds = localPonds() }
        if let listed = try? await client.quickSendPonds(), !listed.isEmpty { state.ponds = listed }
        if state.ponds.isEmpty { state.ponds = localPonds() }
        let open = PondColour.openPond().flatMap { pondsModel.native(key: $0)?.id }
        let preferred = state.taskRef?.pondId ?? state.target.flatMap { NativeSessionId(hostSessionId: $0.hostSessionId) }.flatMap { work.duck(sessionId: $0.rawValue)?.pond }
        if state.pondId == nil || state.taskRef != nil || state.target != nil {
            state.pondId = QuickSendPondList.initial(state.ponds, preferred: preferred, open: open, last: UserDefaults.standard.string(forKey: QuickSendPrefs.lastPondKey))?.id
        }
        state.refreshPondRows()
        await loadMentionables()
        if let ref = state.taskRef {
            let room = rooms.model(for: ref.pondId)
            if !room.feed.loaded { await room.session.warm() }
            // The card may already be in the feed (no change for `onChange` to see): take it now. One that never comes leaves a plain popup.
            if let card = room.feed.jobs.first(where: { $0.id == ref.taskId })?.card { cardChanged(card) } else { state.taskRef = nil }
        }
    }

    private func loadMentionables() async {
        guard let id = state.pondId else { return }
        let found = try? await RoomClient(host: model.nativeHost).mentionables(project: id)
        guard state.pondId == id else { return }
        state.mentionables = found ?? QuickSendInputs.Mentionables()
        refreshMentions()
    }

    /// Ponds this Mac knows, when the daemon cannot list them: its own order, no ages.
    private func localPonds() -> [QuickSendInputs.Pond] {
        (pondsModel.directory?.ponds ?? []).filter { !$0.hidden }.compactMap { pond in
            guard let project = pondsModel.native(key: pond.id), !project.id.isEmpty else { return nil }
            return QuickSendInputs.Pond(id: project.id, name: pondsModel.name(key: pond.id))
        }
    }

    // MARK: A clicked notification's card

    private func cardChanged(_ card: WorkCard?) {
        let first = state.taskCard == nil
        state.taskCard = card
        // The reply starts as "@Duck " so it reaches the Duck by the Room's rule.
        if first, let card, state.text.isEmpty {
            state.text = QuickSendTask.prefill(duckName: card.duck.name)
            state.focus += 1
        }
    }

    private func taskSection(card: WorkCard?, room: PondRoomModel?) -> AnyView? {
        guard let card, let room else { return nil }
        switch QuickSendTask.phase(card, kind: state.taskRef?.kind ?? .finished, me: state.me) {
        case .loading, .acted: return nil
        case .finished:
            return AnyView(QuickDoneBody(card: card))
        case .question, .approval:
            return AnyView(
                WorkCardView(card: card, local: room.feed.jobLocal[card.id])
                    .environment(\.workCardLook, .popup)
                    .environment(\.roomWork, RoomWorkContext(
                        act: { id, a in Task { await room.act(jobId: id, a, host: model.nativeHost) } },
                        openChat: { _ in openRoom() }, openDuck: { _ in openRoom() })))
        }
    }
}

/// The finished card: the Duck's one sentence and its chips (the Room's done row, without its own avatar: the popup's header has it).
struct QuickDoneBody: View {
    let card: WorkCard

    var body: some View {
        let m = RoomDoneRow(card)
        VStack(alignment: .leading, spacing: 8) {
            Text(verbatim: m.sentence).font(.system(size: 14)).lineSpacing(3).foregroundStyle(Theme.ink)
                .lineLimit(3).fixedSize(horizontal: false, vertical: true)
            if !m.chips.isEmpty {
                FlowLayout(spacing: 6) { ForEach(m.chips) { RoomChipView(chip: $0) } }
            }
        }
        .padding(.leading, 40) // the Room card's body inset: the header's avatar (28) and gap
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine).accessibilityLabel(m.spoken)
    }
}

enum QuickSendPrefs {
    static let lastPondKey = "quickSendLastPond"
}

extension ComposerFieldHandle {
    /// Where the character at UTF-16 `utf16` sits in the surface: x from the surface's left edge, y the bottom of its line from the surface's top.
    func caretPoint(in leftMargin: CGFloat, top topMargin: CGFloat, utf16: Int) -> CGPoint? {
        guard let tv = textView, let lm = tv.layoutManager, let window = tv.window, let content = window.contentView else { return nil }
        let length = (tv.string as NSString).length
        guard length > 0 else { return nil }
        let index = min(max(utf16 - 1, 0), length - 1)
        let glyph = lm.glyphIndexForCharacter(at: index)
        let line = lm.lineFragmentRect(forGlyphAt: glyph, effectiveRange: nil)
        let origin = tv.textContainerOrigin
        let point = tv.convert(NSPoint(x: line.minX + lm.location(forGlyphAt: glyph).x + origin.x, y: line.maxY + origin.y), to: nil)
        // Window coordinates start bottom-left; the surface's start top-left.
        let x = point.x - leftMargin
        let y = content.bounds.height - point.y - topMargin
        return CGPoint(x: x, y: y)
    }
}

private struct QuickHeightKey: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = max(value, nextValue()) }
}
