import AppKit
import SqueakIcons
import SqueakMarkup
import SqueakMacCore
import SwiftUI

// The Squeak window (DESIGN.md §8.10, the workbench): a sidebar of projects, workspaces and chats, the
// workspace's chat tabs with the chat, and an inspector that starts closed. The composer and the answer
// cards use Liquid Glass behind `#available` with material fallbacks (Glass.swift). Nothing here sends by itself: an answer card,
// the Send button and ⌘↩ are deliberate taps.

struct ConversationView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// The person's own choices, kept across launches. The inspector starts closed (§8.10).
    /// The sidebar's fold and width live in the dock layout, so each workspace remembers them (and Reset restores them).
    private var sidebarHiddenSaved: Bool {
        get { DockStore.shared.layout.sidebarCollapsed }
        nonmutating set { DockStore.shared.update { $0.sidebarCollapsed = newValue } }
    }
    /// Where the Pond, Code and Terminal panels sit (DockLayout); the old inspector/terminal keys are read once, to migrate.
    private var dock: DockStore { DockStore.shared }
    private var inspectorTabRaw: String { get { InspectorTabMemory.read(workspace: model.focus.workspace) } nonmutating set { InspectorTabMemory.write(newValue, workspace: model.focus.workspace) } }
    /// Pane widths, remembered across launches (§8.10: sidebar 200–360, inspector 280–560). The inspector's 0 means
    /// "not dragged yet": it takes its share of the window (30%).
    private var sidebarWidthSaved: Double { DockStore.shared.layout.sidebarWidth ?? PaneWidths.sidebarDefault }
    private var sidebarWidthBinding: Binding<Double> {
        Binding(get: { sidebarWidthSaved }, set: { v in DockStore.shared.update { $0.setSidebarWidth(v) } })
    }
    @State private var windowWidth: Double = 1440
    @State private var columnHeight: Double = 800
    /// Zen mode (⇧⌘.): both side panes away; what was open comes back with the same key.
    @State private var zenRestore: ZenState?
    /// The layout before Zen folded the right and bottom zones.
    @State private var zenLayout: DockLayout?
    /// Captures start with the sidebar hidden; a press of the toggle clears it.
    @State private var captureHidden: Bool

    init(initiallySidebarCollapsed: Bool = false) {
        _captureHidden = State(initialValue: initiallySidebarCollapsed)
    }

    private var sidebarHidden: Bool { captureHidden || sidebarHiddenSaved }

    private struct ZenState {}

    private func toggleZen() {
        if let r = zenRestore {
            _ = r
            if let saved = zenLayout { dock.update { $0 = saved } }
            zenRestore = nil
            zenLayout = nil
        } else {
            zenRestore = ZenState()
            zenLayout = dock.layout
            dock.update { $0 = $0.zen() }
        }
    }

    private func paneTransition(_ edge: Edge) -> AnyTransition { Motion.slide(edge) }

    private func toggleSidebar() {
        captureHidden = false
        sidebarHiddenSaved = !sidebarHidden
    }

    /// What the right zone takes before it is dragged: its share of the room beside the sidebar.
    private func inspectorFallback(sidebarOpen: Bool) -> Double {
        PaneWidths.inspectorDefault(
            window: windowWidth,
            sidebar: sidebarOpen ? PaneWidths.clamp(sidebarWidthSaved, PaneWidths.sidebarRange, fallback: PaneWidths.sidebarDefault) : 0)
    }

    private var inspectorWidthSaved: Binding<Double> {
        Binding(get: { dock.layout.right.size ?? 0 }, set: { v in dock.update { $0.setSize(v > 0 ? v : nil, for: .right) } })
    }

    /// The window's narrowest content: sidebar min + centre min (+ right min while the right zone is shown).
    private var minContentWidth: CGFloat {
        let right = InspectorStash.rightVisible(dock.layout, files: dock.files, terminals: dock.activeTerminals, threads: dock.threads, ducklings: dock.ducklings) && !dock.layout.right.collapsed
            && !model.focus.isSettings && model.selectedSession != nil
        let base = CGFloat(PaneLayoutSolver.minimumWindowWidth(sidebarShown: model.focus.isSettings || !sidebarHidden, rightShown: right))
        // New layout Duck view: the rail always, and the work pane's own minimum while it is open.
        guard !model.focus.isSettings, isNewDuckView || pondScopeNow != nil else { return base }
        let pane = WorkPaneStore.shared.pane.shown != nil ? CGFloat(WorkPaneMetrics.range.lowerBound) : 0
        return base + CGFloat(WorkPaneMetrics.railWidth) + pane
    }

    /// The new layout's Duck view: a chat in a Pond this Mac hosts, with the rail and work pane (DESIGN.md 8.12).
    private var isNewDuckView: Bool {
        guard model.focus.page == .chat, roomContext == nil else { return false }
        return WorkPaneActions.isDuckView(model.selectedSession)
    }

    /// The Pond whose page is on screen, when the new layout gives it a Pond-scoped rail and pane (DESIGN.md 8.12).
    private var pondScopeNow: PondWorkScope? {
        // The Dashboard, the Room and the New duck page are the Pond's own pages: all three carry the Pond's rail and pane.
        return WorkPaneActions.pondScope(model: model)
    }

    var body: some View {
        // The width the solver is fed is measured on a layer that takes exactly what the window proposes and never
        // grows with its content (a background on the content itself fed its own overflow back into the solver, so a
        // dragged inspector made the "window" wider and the panes ran off both edges). The content sits in an overlay,
        // which cannot change its container's size.
        Color.clear
            .frame(minWidth: minContentWidth, maxWidth: .infinity, minHeight: 620, maxHeight: .infinity)
            // Below the standard title bar (DESIGN.md §8.10): nothing runs under it.
            .background(GeometryReader { geo in
                Color.clear.onAppear { windowWidth = geo.size.width }.onChange(of: geo.size.width) { _, w in windowWidth = w }
            })
            .overlay(alignment: .topLeading) { windowContent }
    }

    /// The room inspector is open on arrival; hiding it is remembered for this app session only.
    @State private var roomInspectorOpen = true

    /// The pond page on screen (Dashboard or Room), if any: its project id and the pond's directory key.
    private var roomContext: (projectId: String, key: String)? {
        guard InspectorStash.roomEnabled else { return nil }
        guard case .pondHome(let key) = model.baseLocation else { return nil }
        if let waiting = PondsModel.shared.pond(key: key), PondStates.isGreyedRow(waiting) { return nil }
        return PondsModel.shared.native(key: key).map { ($0.id, key) }
    }

    @ViewBuilder private var windowContent: some View {
        @Bindable var model = model
        @Bindable var git = model.git
        let layout = dock.layout
        let dockFiles = dock.files
        let dockTerminals = dock.activeTerminals
        let dockThreads = dock.threads
        let dockDucklings = dock.ducklings
        let rightAvailable = InspectorStash.rightVisible(layout, files: dockFiles, terminals: dockTerminals, threads: dockThreads, ducklings: dockDucklings)
        let rightWanted = rightAvailable && !layout.right.collapsed
        // While the pond room is shown, the right zone is the room's inspector (Flock, Invite, Today, Pond controls), at
        // any window width the solver can fit, with its own open/closed choice.
        let focus = model.focus
        let roomCtx = roomContext
        // The Dashboard has no side panel: its content (who is here, Tasks, Notebook) is in the page. Only the Room has one.
        // The new layout has no panel in the Room either: its rail and work pane are Pond-scoped (below). Only the classic
        // layout keeps the Room's right column.
        let roomPanel = !MacLayoutPreference.shared.isNew && (roomCtx.map { RoomViewPref.shared.mode(for: $0.key) == .room } ?? false)
        let showingSettings = focus.isSettings
        // The right zone belongs to the page: a chat's dock column, or a pond home's room inspector.
        let chatOpen = focus.page == .chat && model.selectedSession != nil
        // The Dashboard keeps its right zone too (its shells and "+"), open or closed by the same dock toggle as a chat's.
        // The Dashboard has no right zone (owner, 2026-11-24): it is a full-width board.
        let homeCtx = false
        // New layout (DESIGN.md 8.12): a Duck's view has no right inspector (stage 2 adds the icon rail and work pane); the
        // Room's right side is the Pond panel. A Pond with no host project here keeps today's zone.
        let newDuckView = chatOpen && roomCtx == nil && WorkPaneActions.isDuckView(model.selectedSession)
        let workPane = WorkPaneStore.shared.pane
        let duckSession = newDuckView ? model.selectedSession : nil
        let pondScope = pondScopeNow
        let paneScope: WorkPaneScope? = duckSession.map { .duck($0) } ?? pondScope.map { .pond($0) }
        let paneView = paneScope.flatMap { workPane.current == $0.key ? workPane.shown : nil }
        let showsInspectorWanted = roomCtx != nil ? (roomInspectorOpen && roomPanel) : homeCtx ? !layout.right.collapsed : (rightWanted && chatOpen && !newDuckView)
        // One solver decides every width, so the panes can never add up to more than the window.
        let solved = PaneLayoutSolver.solve(
            window: windowWidth,
            sidebar: .init(shown: !sidebarHidden, preferred: sidebarWidthSaved, range: PaneWidths.sidebarRange),
            right: .init(
                shown: showsInspectorWanted,
                preferred: (dock.layout.right.size ?? 0) > 0 ? dock.layout.right.size! : PaneWidths.inspectorDefault(window: windowWidth, sidebar: sidebarHidden ? 0 : sidebarWidthSaved),
                range: PaneWidths.inspectorRange))
        let showsInspector = showsInspectorWanted && solved.rightShown
        let sidebarW = solved.sidebar
        let inspectorW = solved.right
        let toggleRightPane: () -> Void = {
            if let paneScope {
                let duck = paneScope.key
                let now = WorkPaneStore.shared.pane
                if now.current == duck, now.shown != nil { WorkPaneStore.shared.close() } else { WorkPaneStore.shared.open(.terminal, duck: duck) }
                return
            }
            guard roomCtx != nil ? roomPanel : (rightAvailable || homeCtx) else { return }; if roomCtx != nil { roomInspectorOpen.toggle() } else if homeCtx { dock.update { $0.setCollapsed(!$0.right.collapsed, for: .right) } } else { dock.update { $0.toggleRight() } } }
        let paneOpen = chatOpen || roomCtx != nil || homeCtx
        HStack(spacing: 0) {
            // The sidebar slot stays put when Settings opens or closes: only what is inside it changes, crossfading in
            // place (no horizontal travel); the slot itself still slides when the sidebar is toggled.
            if showingSettings || !sidebarHidden {
                ZStack(alignment: .topLeading) {
                    if showingSettings {
                        SettingsSidebar()
                            .transition(Motion.morph(entering: true))
                    } else {
                        WorkbenchSidebar(width: sidebarW)
                            .overlay(alignment: .trailing) {
                                PaneResizeHandle(
                                    edge: .trailing, width: Binding(get: { sidebarW }, set: { sidebarWidthBinding.wrappedValue = $0 }), range: PaneWidths.sidebarRange, fallback: PaneWidths.sidebarDefault,
                                    window: windowWidth, otherPane: showsInspector ? inspectorW : 0)
                            }
                            .transition(Motion.morph(entering: false))
                    }
                }
                .frame(width: showingSettings ? Metrics.workbenchSidebar : sidebarW)
                .frame(maxHeight: .infinity, alignment: .topLeading)
                .background(SidebarBackground(edge: false))
                .transition(paneTransition(.leading)).zIndex(1)
            }
            // The workbench stays mounted under Settings (its chat keeps its scroll, focus and state); Settings is a layer
            // above it, present only while shown.
            ZStack(alignment: .topLeading) {
                let placement = (chatOpen && roomCtx == nil && !newDuckView) ? DockBottomPlacement.of(layout, files: dockFiles, terminals: dockTerminals, threads: dockThreads, ducklings: dockDucklings) : .none
                HStack(spacing: 0) {
                    VStack(spacing: 0) {
                        WorkbenchCentre(
                            sidebarHidden: sidebarHidden, inspectorOpen: showsInspector && paneOpen,
                            
                            toggleSidebar: toggleSidebar
                        )
                        .pondWashGround()
                        if placement == .underCentre { DockBottomZone(session: model.selectedSession, columnHeight: columnHeight) }
                    }
                    // The centre takes every point the sidebar and right zone leave (never a width worked out from a
                    // measured window, which could come up short and leave gaps); its minimum keeps overflow impossible.
                    .frame(minWidth: PaneWidths.centreMin, maxWidth: .infinity)
                    .clipped()
                    // The chat takes its final width at once and reflows once; only the pane itself slides.
                    .transaction(value: paneView) { $0.animation = nil }
                    if let paneScope {
                        if let paneView {
                            let paneW = CGFloat(WorkPaneMetrics.drawn(stored: workPane.storedWidth(duck: paneScope.key), window: windowWidth, sidebar: sidebarHidden ? 0 : sidebarW))
                            WorkPanePane(scope: paneScope, width: paneW)
                                .id(paneScope.key)
                                .overlay(alignment: .leading) {
                                    PaneResizeHandle(
                                        edge: .leading, width: Binding(get: { paneW }, set: { WorkPaneStore.shared.setWidth($0, duck: paneScope.key) }),
                                        range: WorkPaneMetrics.range, fallback: WorkPaneMetrics.defaultWidth,
                                        window: windowWidth, otherPane: (sidebarHidden ? 0 : sidebarW) + WorkPaneMetrics.railWidth)
                                }
                                .transition(paneTransition(.trailing)).zIndex(1)
                        }
                        WorkPaneRail(scope: paneScope)
                    }
                    if showsInspector, paneOpen {
                        VStack(spacing: 0) {
                            if let roomCtx {
                                RoomRightColumn(projectId: roomCtx.projectId, key: roomCtx.key, width: inspectorW)
                            }
                            else if homeCtx { HomeInspectorZone(width: inspectorW) }
                            else { DockRightColumn(session: model.selectedSession, width: inspectorW) }
                            if placement == .underRight { DockBottomZone(session: model.selectedSession, columnHeight: columnHeight).frame(width: inspectorW)
                                    .overlay(alignment: .leading) { Rectangle().fill(Theme.line).frame(width: 1).ignoresSafeArea() }
                            }
                        }
                        .overlay(alignment: .leading) {
                            PaneResizeHandle(
                                edge: .leading, width: Binding(get: { inspectorW }, set: { inspectorWidthSaved.wrappedValue = $0 }), range: PaneWidths.inspectorRange, fallback: inspectorFallback(sidebarOpen: !sidebarHidden),
                                window: windowWidth, otherPane: sidebarHidden ? 0 : sidebarW)
                        }
                        .transition(paneTransition(.trailing)).zIndex(1)
                    }
                }
                .background(GeometryReader { g in
                    Color.clear.onAppear { columnHeight = g.size.height }.onChange(of: g.size.height) { _, h in columnHeight = h }
                })
                // Every column draws the same wash from the window's very top (`pondWashGround`), so they read as one surface.
                .environment(\.pondWashKey, paneOpen ? PondColour.openPond(model.selectedSession) : nil)
                // Thin strips at the edges that have no zone, while a panel is being dragged.
                .overlay(alignment: .trailing) {
                    if chatOpen, dock.dragging != nil, !showsInspector { DockEdgeStrip(zone: .right) }
                }
                .overlay(alignment: .bottom) {
                    if chatOpen, dock.dragging != nil, !layout.isZoneVisible(.bottom, files: dockFiles, terminals: dockTerminals, threads: dockThreads, ducklings: dockDucklings) { DockEdgeStrip(zone: .bottom) }
                }
                .workbenchLayer(hidden: showingSettings)
                if showingSettings { SettingsDetail().squeakWindowCanvas() }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        // Panes slide at motion-standard (§7) and the toggles ride their edges; Reduce Motion crossfades, with no travel.
        .animation(Motion.standard, value: sidebarHidden)
        .animation(Motion.standard, value: showingSettings)
        .animation(Motion.standard, value: showsInspector && paneOpen)
        .animation(Motion.standard, value: paneView)
        .onChange(of: paneScope?.key, initial: true) { _, key in
            if let key { WorkPaneStore.shared.switched(to: key) }
        }
        .onChange(of: dock.isTerminalShowing, initial: true) { _, showing in
            if showing { TerminalHost.shared.focusPending = true }
            KeyFocus.shared.setTerminalOpen(showing)
        }
        .onAppear {
            DockDragMonitor.install()
            // The Pond panel never docks in the centre: dropping it there opens the pond dashboard.
            dock.openPondDashboard = { [model] in
                let key = model.focus.pond ?? model.selectedSession.flatMap { PondsModel.shared.key(of: $0) }
                if let key { model.openPondHome(key) }
            }
        }
        .onDisappear { KeyFocus.shared.setTerminalOpen(false) }
        .clipped()
        .overlay {
            if !showingSettings {
                PaneToggleOverlay(
                    leftOpen: !sidebarHidden, rightOpen: showsInspector && paneOpen, showsRight: paneOpen && !newDuckView && pondScope == nil && (roomCtx != nil ? roomPanel : (rightAvailable || homeCtx)), window: windowWidth, sidebarWidth: sidebarW,
                    inspectorWidth: inspectorW, toggleLeft: toggleSidebar, toggleRight: toggleRightPane
                )
                .animation(Motion.standard, value: sidebarHidden)
                .animation(Motion.standard, value: showsInspector && paneOpen)
            }
        }
        .overlay(alignment: .topLeading) {
            WorkbenchNavigation(sidebarHidden: sidebarHidden)
                .opacity(showingSettings ? 0 : 1)
                .allowsHitTesting(!showingSettings)
                .accessibilityHidden(showingSettings)
        }
        // Extend the whole clipping/overlay coordinate space into the title bar. Extending only
        // the children let the parent clip their headers off in a normal (non-fullscreen) window.
        // Below the standard title bar (DESIGN.md §8.10): nothing runs under it.
        .modifier(WindowStyling())
        .squeakWindowCanvas()
        .onReceive(NotificationCenter.default.publisher(for: .squeakToggleSidebar)) { _ in toggleSidebar() }
        .onReceive(NotificationCenter.default.publisher(for: .squeakToggleInspector)) { _ in toggleRightPane() }
        // ⌥⌘C shows the Code panel, or closes it when it is the one showing; a diff opened anywhere shows it too.
        .onReceive(NotificationCenter.default.publisher(for: .squeakToggleCode)) { _ in if !WorkPaneActions.toggleRail(.changes, model: model) { dock.update { $0.toggle(.code) } } }
        .onReceive(NotificationCenter.default.publisher(for: .squeakShowCode)) { _ in if !WorkPaneActions.showRail(.changes, model: model) { dock.update { $0.show(.code) } } }
        .onReceive(NotificationCenter.default.publisher(for: .squeakShowFiles)) { _ in
            if WorkPaneActions.showRail(.files, model: model) { return }
            inspectorTabRaw = InspectorTab.files.rawValue
            dock.update { $0.show(.code) }
        }
        // ⌘J shows the terminal wherever it is docked, or closes it when it is the one showing.
        .onReceive(NotificationCenter.default.publisher(for: .squeakToggleTerminal)) { _ in TerminalActions.toggle(model) }
        .background(ConversationWindowReader())
        .commandPalette()
        .background {
            // ⌘\ also toggles the sidebar; ⌘⌥B the inspector and ⌘⌥1/2/3 its tabs, wherever focus is.
            VStack {
                Button("Toggle Sidebar") { toggleSidebar() }
                    .keyboardShortcut("\\", modifiers: .command)
                ForEach(Array(InspectorTab.available(native: model.selectedSession?.source == .squeak).enumerated()), id: \.element) { i, t in
                    Button("Inspector: \(t.title)") {
                        // New layout: Files and Changes are the rail's lists; Review opens the Duck's changes as one tab.
                        if t == .review, let cwd = model.selectedSession?.cwd, !cwd.isEmpty, WorkPaneActions.isDuckView(model.selectedSession) {
                            model.filesModel(root: cwd).showReview()
                            return
                        }
                        if WorkPaneActions.showRail(t == .files ? .files : .changes, model: model) { return }
                        inspectorTabRaw = t.rawValue; dock.update { $0.show(.code) }
                    }
                        .keyboardShortcut(KeyEquivalent(Character("\(i + 1)")), modifiers: [.command, .option])
                }
                GitShortcuts()
                WorkbenchShortcuts()
                Button("Zen mode") { toggleZen() }.keyboardShortcut(".", modifiers: [.command, .shift])
                if showingSettings {
                    Button("Back to sessions") { model.closeSettings() }
                        .keyboardShortcut(.cancelAction)
                }
            }
            .opacity(0).accessibilityHidden(true)
        }
        .sheet(item: $model.permissionSheet) { kind in PermissionSheet(kind: kind) }
        .sheet(item: $git.mergeConfirm) { MergeConfirmSheet(confirm: $0) }
    }
}

/// A permission's explainer over the window, opened by a menu-bar tip. Ticks by itself once macOS says yes.
private struct PermissionSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let kind: PermissionKind

    var body: some View {
        VStack(alignment: .trailing, spacing: Space.m) {
            PermissionExplainer(kind: kind, handsReader: { await model.client.handsGrants() })
            Button("Done") { dismiss() }.buttonStyle(SecondaryButtonStyle())
        }
        .padding(Space.l)
        .frame(width: 420)
    }
}

extension Notification.Name {
    static let squeakToggleSidebar = Notification.Name("SqueakToggleSidebar")
}

/// Tells the model which NSWindow hosts the conversation, so "on screen" means this window and
/// not Settings or any other ordinary window.
private struct ConversationWindowReader: NSViewRepresentable {
    func makeNSView(context: Context) -> NSView { Reader() }
    func updateNSView(_ view: NSView, context: Context) {}

    private final class Reader: NSView {
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            let w = window
            if let w {
                ActivationPolicyController.makeOrdinary(w)
                // Seamless chrome: the columns' own backgrounds run to the top edge, under the traffic lights.
                // macOS's standard title bar (DESIGN.md §8.10): an opaque strip holding only the system window buttons; the
                // content starts below it. No custom chrome, no titlebar views touched, no custom full-screen controls.
                w.titleVisibility = .hidden
                w.styleMask.insert([.closable, .miniaturizable, .resizable])
                w.collectionBehavior.remove(.fullScreenNone)
                w.collectionBehavior.insert(.fullScreenPrimary)
                // A window that opens already in full screen starts the bar-less chrome at once.
                if w.styleMask.contains(.fullScreen) { Reader.setChrome(w, fullScreen: true) }
                // Opaque, warm near-black (§3.2): no material shows through.
                w.isOpaque = true
                w.backgroundColor = NSColor(name: nil) { a in
                    NSColor(hex: a.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? Tokens.Dark.bg : Tokens.Light.bg)
                }
            }
            Task { @MainActor in
                AppModel.shared.conversationWindow = w
                if let w { Self.restoreFullScreenOnce(w) }
            }
            observeFullScreen(w)
        }

        private static var fullScreenRestored = false
        /// The first time the main window shows in a run, it goes back to full screen if it was in it when the app
        /// last went down (on its saved display: AppKit puts a new window on the active one).
        @MainActor static func restoreFullScreenOnce(_ w: NSWindow) {
            let env = ProcessInfo.processInfo.environment
            let saved = UserDefaults.standard.bool(forKey: LaunchWindowPolicy.fullScreenKey)
            guard LaunchWindowPolicy.restoresFullScreen(saved: saved, alreadyRestored: fullScreenRestored,
                                                        captureOrDemo: env["SQUEAK_MAC_CAPTURE"] != nil || env["SQUEAK_MAC_DEMO"] != nil) else { return }
            fullScreenRestored = true
            // Only once the app is a regular app and the window is on screen and key: a toggle before that makes
            // AppKit post willEnterFullScreen and then fail, which used to leave the lights hidden for good.
            var tries = 0
            func attempt() {
                tries += 1
                let ready = LaunchWindowPolicy.canRestoreFullScreen(appIsRegular: NSApp.activationPolicy() == .regular,
                                                                    windowVisible: w.isVisible, windowIsKey: w.isKeyWindow)
                if w.styleMask.contains(.fullScreen) { return }
                if ready {
                    w.collectionBehavior.insert(.fullScreenPrimary)
                    w.toggleFullScreen(nil)
                    // If it did not take, leave the window windowed with its lights.
                    DispatchQueue.main.asyncAfter(deadline: .now() + 4) { syncChrome(w) }
                } else if tries < 40 {
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { attempt() }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { attempt() }
        }

        /// Chrome and the model follow what the window really is, so a transition that failed or was interrupted
        /// can never leave the traffic lights hidden.
        @MainActor static func syncChrome(_ w: NSWindow) {
            let actual = w.styleMask.contains(.fullScreen)
            setChrome(w, fullScreen: actual)
            if AppModel.shared.conversationFullScreen != actual { AppModel.shared.conversationFullScreen = actual }
        }

        /// Windowed: the system buttons go to an absolute spot (`TitlebarAlignment.windowedButtonOrigin`): the close
        /// button's circle in full screen's column, all three on the top row's centre line. AppKit re-lays them out on
        /// resize, full-screen exit, key/appearance changes and sidebar changes, so every one of those (and each
        /// button's own frame change) looks again; setting an already-correct frame is skipped, so it cannot loop.
        static func alignLights(_ w: NSWindow) {
            guard !w.styleMask.contains(.fullScreen), let close = w.standardWindowButton(.closeButton),
                  let parent = close.superview else { return }
            let types: [NSWindow.ButtonType] = [.closeButton, .miniaturizeButton, .zoomButton]
            for (i, type) in types.enumerated() {
                guard let b = w.standardWindowButton(type), b.superview === parent else { continue }
                let o = TitlebarAlignment.windowedButtonOrigin(index: i, buttonWidth: Double(b.frame.width), buttonHeight: Double(b.frame.height),
                                                               windowHeight: Double(w.frame.height), rowHeight: Double(Metrics.header))
                // Window coordinates -> the buttons' superview, whatever its flipping or offset.
                let target = parent.convert(NSRect(x: o.x, y: o.y, width: b.frame.width, height: b.frame.height), from: nil).origin
                if abs(b.frame.origin.x - target.x) >= 0.25 || abs(b.frame.origin.y - target.y) >= 0.25 { b.setFrameOrigin(target) }
            }
        }

        /// The system titlebar (the top ~28 pt) paints its own background/material/scroll-edge pocket even when transparent,
        /// which showed as a band across the top row. Those views are hidden (never the container: the buttons live in it,
        /// and full screen fades it by alpha) so the row's own surface is the only one.
        static func clearTitlebarSurface(_ w: NSWindow) {
            w.titlebarSeparatorStyle = .none
            guard let close = w.standardWindowButton(.closeButton) else { return }
            var container: NSView? = close.superview
            while let c = container, !String(describing: type(of: c)).contains("NSTitlebarContainerView") { container = c.superview }
            guard let root = container else { return }
            func walk(_ v: NSView) {
                for sub in v.subviews {
                    if TitlebarSurface.paintsBackground(className: String(describing: type(of: sub))) { sub.isHidden = true } else { walk(sub) }
                }
            }
            walk(root)
        }

        private var titlebarTokens: [NSObjectProtocol] = []
        private func observeTitlebar(_ w: NSWindow?) {
            titlebarTokens.forEach(NotificationCenter.default.removeObserver)
            titlebarTokens = []
            guard let w else { return }
            let nc = NotificationCenter.default
            let again: @Sendable (Notification) -> Void = { _ in
                DispatchQueue.main.async { MainActor.assumeIsolated { Reader.clearTitlebarSurface(w); Reader.alignLights(w) } }
            }
            let names: [Notification.Name] = [NSWindow.didResizeNotification, NSWindow.didEndLiveResizeNotification,
                NSWindow.didExitFullScreenNotification, NSWindow.didBecomeKeyNotification,
                NSWindow.didChangeScreenNotification, NSWindow.didMoveNotification]
            for n in names { titlebarTokens.append(nc.addObserver(forName: n, object: w, queue: .main, using: again)) }
            // Appearance changes and any relayout of the titlebar's own container.
            if let parent = w.standardWindowButton(.closeButton)?.superview {
                parent.postsFrameChangedNotifications = true
                titlebarTokens.append(nc.addObserver(forName: NSView.frameDidChangeNotification, object: parent, queue: .main, using: again))
            }
            // AppKit resets a button's frame when it lays the titlebar out: look again whenever one moves.
            for type in [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton] {
                guard let b = w.standardWindowButton(type) else { continue }
                b.postsFrameChangedNotifications = true
                titlebarTokens.append(nc.addObserver(forName: NSView.frameDidChangeNotification, object: b, queue: .main, using: again))
            }
            appearanceObs = w.observe(\.effectiveAppearance) { _, _ in again(Notification(name: .init("x"))) }
            DispatchQueue.main.async { MainActor.assumeIsolated { Reader.alignLights(w) } }
        }
        private var appearanceObs: NSKeyValueObservation?

        private var tokens: [NSObjectProtocol] = []

        /// Full screen has no bar: no toolbar and no presentation-option override, so AppKit reserves nothing at rest; its
        /// titlebar reveal is made to draw nothing (FullScreenLightsController) and Squeak's own controls slide into the
        /// sidebar's top row instead. Windowed keeps the system traffic lights.
        static func setChrome(_ w: NSWindow, fullScreen: Bool) {
            // The standard title bar needs nothing here: macOS shows its own buttons in full screen with the menu bar.
        }

        /// Full screen hides the traffic lights: the sidebar's top bar and the pane toggles drop their clearance for
        /// them. The state is set when the transition starts, so the layout is right as the window grows, not after.
        private func observeFullScreen(_ w: NSWindow?) {
            tokens.forEach(NotificationCenter.default.removeObserver)
            tokens = []
            guard let w else { return }
            let nc = NotificationCenter.default
            for (name, value) in [(NSWindow.willEnterFullScreenNotification, true), (NSWindow.didExitFullScreenNotification, false)] {
                tokens.append(nc.addObserver(forName: name, object: w, queue: .main) { _ in
                    Task { @MainActor in
                        Reader.setChrome(w, fullScreen: value)
                        AppModel.shared.conversationFullScreen = value
                    }
                })
            }
            // The transition can fail (AppKit has no public notification for it): look at the real state when it
            // settles, when the window becomes key, and after a while following the start of a transition.
            for name in [NSWindow.didEnterFullScreenNotification, NSWindow.didBecomeKeyNotification] {
                tokens.append(nc.addObserver(forName: name, object: w, queue: .main) { _ in
                    Task { @MainActor in Reader.syncChrome(w) }
                })
            }
            tokens.append(nc.addObserver(forName: NSWindow.willEnterFullScreenNotification, object: w, queue: .main) { _ in
                for delay in [1.5, 5.0] {
                    DispatchQueue.main.asyncAfter(deadline: .now() + delay) { MainActor.assumeIsolated { Reader.syncChrome(w) } }
                }
            })
            Task { @MainActor in Reader.syncChrome(w) }
        }
    }
}

/// The title leaves the toolbar: each column has its own heading. (⌘K lives on the sidebar's search field.)
private struct WindowStyling: ViewModifier {
    func body(content: Content) -> some View {
        // No toolbar-background override: a hidden (see-through) toolbar background put a transparent strip over the
        // content in full screen and held the window to ~10 fps there (measured 2026-11-19). The system draws it.
        if #available(macOS 15, *) {
            content.toolbar(removing: .title)
        } else {
            content
        }
    }
}
