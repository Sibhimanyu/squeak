import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

/// What the New thread page opens on after a branch was made, or a branch's "+" was pressed.
struct NativeSheetPreset: Equatable {
    var projectId: String
    var workspaceId: String?
    var error: String?
    /// A suggested first message (a branch made from an issue); only fills an empty message box.
    var text: String? = nil
}

/// The desktop window owns its creation pages: New pond, New branch, New thread (DESIGN.md "Create") and the
/// quick message. The menu-bar popup uses PopupNav and its own state.
@MainActor @Observable
final class NewChatController {
    static let shared = NewChatController()
    let quickState = QuickState()
    let pond = NewPondState()
    let branch = NewBranchState()
    let thread = NewThreadState()

    /// `pondKey` names the Pond the page is for when the caller knows it (the Pond's front door, `openStart`): the page's
    /// location always carries its Pond, so the focus, the top bar and the switch agree on it (a start that runs on the
    /// Owner's Mac names no local project).
    func open(_ route: NewPage, text: String? = nil, error: String? = nil, pondThread: PondThreadContext? = nil, refused: Bool = false,
              pondKey: String? = nil) {
        let model = AppModel.shared
        // Threads and streams live in a pond: with none yet, the page that makes one opens instead.
        var (route, needsPond) = NewPages.resolve(route, hasPond: model.hasPonds)
        // A new duck in a Pond (a Pond named, or ⌘N choosing one) always goes through the one front door: it opens that
        // Pond's New duck page with the daemon's answer, never another Pond's page (a named Stream is its own target).
        if pondThread == nil, case .thread(let projectId, let workspaceId) = route {
            if projectId == nil { route = Self.globalTarget(route, model: model) }
            if case .thread(let id?, let stream) = route {
                model.openStart(pondKey: PondsModel.shared.key(forProject: id), place: stream, text: text, error: error)
                return
            }
        }
        switch route {
        case .pond:
            pond.reset()
            pond.notice = needsPond ? NewPages.makePondFirst : nil
            enter(.newPond)
        case .branch(let projectId, let source):
            branch.prepare(model: model, projectId: projectId, preset: source)
            if let error { branch.error = error }
            enter(.newBranch, projectId: projectId)
        case .thread(let projectId, let workspaceId):
            thread.prepare(model: model, route: route, projectId: projectId, workspaceId: workspaceId, text: text, error: error, pond: pondThread,
                           contextPond: projectId == nil && workspaceId == nil && pondThread == nil)
            thread.refused = refused
            enter(.newThread, projectId: projectId, workspaceId: workspaceId, pondKey: pondKey)
        case .hostThread(let workspaceId):
            thread.prepare(model: model, route: route, hostWorkspaceId: workspaceId)
            enter(.newThread, workspaceId: workspaceId)
        }
        model.showConversationWindow()
    }

    /// ⌘N and the palette name no Pond: the one the newest chat ran in, else the one the person is in, else the first. With
    /// no Pond at all the result is New pond.
    private static func globalTarget(_ route: NewPage, model: AppModel) -> NewPage {
        let live = model.git.workspaces.filter { $0.state != "archived" }
        let projects = model.native.projects
        // Where a thread last ran: the newest Squeak chat's folder is a live stream, or a pond's own folder (Main).
        var recent: [NewThreadTarget.Recent] = []
        for w in model.sidebarTree.projects.flatMap(\.workspaces) {
            for c in w.chats where c.source == .squeak {
                guard let cwd = c.cwd, let at = c.lastActivityAt else { continue }
                if let s = live.first(where: { $0.path == cwd }) { recent.append(.init(projectId: s.projectId, workspaceId: s.id, at: at)) }
                else if let p = projects.first(where: { $0.rootPath == cwd }) { recent.append(.init(projectId: p.id, workspaceId: nil, at: at)) }
            }
        }
        return NewThreadTarget.resolve(route, projectIds: projects.map(\.id), recent: recent,
                                       preferredProjectId: NewThreadState.contextProject(model: model, projects: projects)?.id)
    }

    /// Shows a creation page aimed at the pond (by its directory key) and workspace it targets.
    private func enter(_ page: ComposePage, projectId: String? = nil, workspaceId: String? = nil, pondKey: String? = nil) {
        AppModel.shared.location = .compose(page, pond: pondKey ?? projectId.map { PondsModel.shared.key(forProject: $0) }, workspace: workspaceId)
    }

    /// Opens New thread on a branch the host just made (or, with an error, on its pond).
    func show(nativePreset preset: NativeSheetPreset) {
        open(.thread(projectId: preset.projectId, workspaceId: preset.workspaceId), text: preset.text, error: preset.error)
    }

    /// ⌘N and the palette: New thread on the most recently active branch.
    func show(preselect hostWorkspaceId: String? = nil) {
        if let id = hostWorkspaceId { open(.hostThread(workspaceId: id)) }
        else { open(NewPages.page(for: .newThreadShortcut)) }
    }

    func showCreate() { open(NewPages.page(for: .sidebarCreate)) }

    func showQuickMessage() {
        let model = AppModel.shared
        quickState.prepare(model: model, explicit: model.focus.chat)
        quickState.focus += 1
        model.location = .compose(.quickMessage, pond: nil, workspace: nil)
        model.showConversationWindow()
    }

    /// Closes the creation page on screen, if any.
    func hide() { AppModel.shared.closeComposePage() }

    /// The quick message page was left, by any way out: its draft is kept for the next time.
    func quickMessageClosed() {
        quickState.stashDraft()
        quickState.epoch += 1
        quickState.context.clear()
    }
}

/// Which control a start was pressed on, so a refusal shows next to it: the Dashboard's button has a line under it, any other
/// control opens the page with the sentence on its error line.
enum StartControl { case dashboard, page }

extension AppModel {
    typealias StripPlace = (project: SidebarProject, workspace: SidebarWorkspace)

    /// The workspace a chat's tab belongs to: where the sidebar lists it, else the workspace of its folder (a chat just
    /// started, which the list does not carry yet).
    func stripPlace(of key: SessionKey) -> StripPlace? {
        if let p = sidebarTree.place(of: key) ?? pondPageTree.place(of: key) { return p }
        return session(key)?.cwd.flatMap { stripPlace(cwd: $0) }
    }

    /// The workspace whose chats run in `cwd`.
    func stripPlace(cwd: String) -> StripPlace? {
        guard !cwd.isEmpty else { return nil }
        for tree in [sidebarTree, pondPageTree] {
            for project in tree.projects {
                if let w = project.workspaces.first(where: { $0.chats.contains { $0.cwd == cwd } }) { return (project, w) }
            }
        }
        // A brand-new workspace has no chat listed yet: its own row stands in, so the strip shows at once.
        if let w = git.workspaces.first(where: { $0.path == cwd }), let p = native.projects.first(where: { $0.id == w.projectId }) {
            return StripPlaceFromRow.place(project: p, workspace: w)
        }
        if let p = native.projects.first(where: { MainPlace.samePath($0.rootPath, cwd) }), !p.isPlainFolder {
            return StripPlaceFromRow.place(project: p, workspace: nil)
        }
        return nil
    }

    /// The workspace the centre's header and tab strip show for `location`: a chat's own, or the one a New thread page
    /// targets (a named stream, a pond's Main, else the open chat's). Nil elsewhere, and nil for a pond's own thread.
    func centreStripPlace(for location: WorkbenchLocation) -> StripPlace? {
        switch location {
        case .chat(let key): return stripPlace(of: key)
        case .compose(.newThread, let pond, let workspace):
            if let workspace, let path = git.workspaces.first(where: { $0.id == workspace })?.path { return stripPlace(cwd: path) }
            if let pond, let root = native.projects.first(where: { PondsModel.shared.key(forProject: $0.id) == pond })?.rootPath { return stripPlace(cwd: root) }
            guard pond == nil, workspace == nil, NewChatController.shared.thread.pond == nil else { return nil }
            return lastChat.flatMap { stripPlace(of: $0) }
        default: return nil
        }
    }

    /// Opens the Duck a Pond start just made: its chat when this Mac lists it, else the Pond's page for the thread. Never
    /// the Pond page it was started from. Returns the local chat's key, when there is one.
    @discardableResult
    func openStartedPondThread(_ thread: PondThread, pondId: String, firstMessage: String?) async -> SessionKey? {
        let ponds = PondsModel.shared
        let key = ponds.ponds.first { $0.id == pondId }.map { ponds.key(forPond: $0) } ?? pondId
        let local = StartedThreadOpen.localKey(of: thread, among: allSessions.map(\.key))
        // Not listed yet but running on this Mac: adopt the host's row so the Duck opens in its own tab now, the same way
        // every other start does (`adoptStarted`), never a page outside the tab strip.
        var started: SessionKey?
        if local == nil, let id = thread.sessionId.flatMap(NativeSessionId.init(host:)), let s = try? await nativeHost.session(id: id) {
            started = await adoptStarted(s, firstMessage: firstMessage)
        }
        let at = StartedThreadOpen.destination(thread: thread, pond: key, pondId: pondId, local: local, started: started)
        switch at {
        case .chat(let chat): open(chat)
        default: location = at
        }
        showConversationWindow()
        return local ?? started
    }

    /// The sidebar's top "Create".
    func openNewPond() { NewChatController.shared.open(NewPages.page(for: .sidebarCreate)) }

    /// The "+" next to a pond.
    func openNewBranch(projectId: String, source: NewBranchPreset = .newFromDefault) {
        // A plain-folder pond has no streams (the palette and the shortcut still reach here): its "+" is a new duck.
        if native.projects.first(where: { $0.id == projectId })?.isPlainFolder == true {
            openStart(pondKey: PondsModel.shared.key(forProject: projectId))
            return
        }
        NewChatController.shared.open(NewPages.page(for: .pondPlus(projectId: projectId, source: source)))
    }

    /// The "+" on a branch. With no place named, the most recently active branch.
    func openNewThread(projectId: String? = nil, workspaceId: String? = nil) {
        if let projectId, let workspaceId {
            // The Stream's own "+": the one front door, with the Stream named (its place line shows that Stream).
            openStart(pondKey: PondsModel.shared.key(forProject: projectId), place: workspaceId)
        } else {
            NewChatController.shared.open(NewPages.page(for: .newThreadShortcut))
        }
    }

    /// Where a press of any "new duck" control in a Pond goes (the Dashboard's button, the sidebar's "+", New duck, the Main row,
    /// the Pond's page, the centre's "+", Back and Forward, ⌘N and the palette): the daemon's start answer for that Pond
    /// (`PondStartAnswer`, through `PondStartDoor`). It opens the New duck page for that Pond, built from the answer, or says
    /// why not, next to the control that was used. Nothing else in the app decides whether, where or on which Mac.
    /// `place` is a Stream only when the caller named one; `pondKey` is the directory key (the project id), never the name.
    func openStart(pondKey: String, place: String? = nil, text: String? = nil, error: String? = nil, from control: StartControl = .page) {
        let ponds = PondsModel.shared
        let project = ponds.native(key: pondKey)
        let subject = PondStartDoor.Subject(pond: ponds.pond(key: pondKey), projectId: project?.id, name: ponds.name(key: pondKey),
                                            isPlainFolder: project?.isPlainFolder == true, hasMain: project.flatMap { MainPlace(project: $0) } != nil, ducksMode: ducksMode)
        let opening = PondStartDoor.open(subject, stream: place)
        guard let sentence = opening.refusal else {
            ponds.startRefusals.clear(pondKey)
            NewChatController.shared.open(opening.page, text: text, error: error, pondThread: opening.context, pondKey: pondKey)
            return
        }
        switch control {
        case .dashboard: ponds.startRefusals.record(sentence, for: pondKey)
        case .page: NewChatController.shared.open(opening.page, text: text, error: sentence, pondThread: opening.context, refused: true, pondKey: pondKey)
        }
    }

    /// The "+" on a Conductor workspace: a chat there, through the daemon.
    func openNewThread(hostWorkspaceId: String) {
        NewChatController.shared.open(NewPages.page(for: .placeKind(.hostWorkspace(hostWorkspaceId))))
    }
}

/// An integrated desktop page.
struct DesktopComposePage: View {
    let controller = NewChatController.shared

    var body: some View {
        switch AppModel.shared.focus.composePage {
        case .newThread:
            NewThreadPage(state: controller.thread)
        case .newBranch:
            NewBranchPage(state: controller.branch)
        case .newPond:
            NewPondPage(state: controller.pond)
        case .quickMessage:
            VStack(alignment: .leading, spacing: 20) {
                HStack {
                    Text("Quick message").font(.system(size: Metrics.pageTitle, weight: .bold))
                    Spacer()
                    Button("Done") { controller.hide() }.buttonStyle(SecondaryButtonStyle())
                }
                Text("Send a message to an existing chat.").font(Typo.body).foregroundStyle(Theme.muted)
                QuickComposerView(close: { controller.hide() }, embedded: true)
                    .environment(controller.quickState)
                Spacer(minLength: 0)
            }
            .padding(24)
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        case nil:
            EmptyView()
        }
    }
}

// MARK: - AppModel

@MainActor enum PresetSyncGate {
    static var pending: Task<Void, Never>?
    static var running = false
}

enum NewChatWorkspaces { case success([NewChatWorkspace]), outdated, offline }

extension AppModel {
    /// Brings the Mac's copy of the new chat presets level with the daemon's (queued edits first, a one-time
    /// hand-over of presets customised before the daemon held them). With the daemon down the copy stands.
    @discardableResult
    func syncChatPresets() async -> Bool {
        if demoMode { return false }
        // A name is saved on every keystroke: send the burst once, after it settles.
        ChatPresetPreferences.onChange = { [weak self] in
            Task { @MainActor in
                PresetSyncGate.pending?.cancel()
                PresetSyncGate.pending = Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(600))
                    guard !Task.isCancelled else { return }
                    await self?.syncChatPresets()
                }
            }
        }
        while PresetSyncGate.running { try? await Task.sleep(for: .milliseconds(100)) }
        PresetSyncGate.running = true
        defer { PresetSyncGate.running = false }
        return await ChatPresetSync.sync(client: client) == .synced
    }

    func newChatWorkspaces() async -> NewChatWorkspaces {
        if demoMode { return .success(NewChatDemo.workspaces()) }
        do {
            guard let list = try await client.newChatWorkspaces() else { return .outdated }
            return .success(list)
        } catch {
            return .offline
        }
    }

    /// The models a new chat can pick from; empty when it can't be read.
    func newChatModels() async -> [DaemonChatModel] {
        if demoMode { return DemoData.chatModels }
        if !chatModels.isEmpty { return chatModels }
        let list = await client.chatModels()
        if !list.isEmpty { chatModels = list }
        return list
    }

    /// A deliberate press of Start chat. On success the new chat opens as soon as the local reader lists it.
    func startChat(workspaceId: String, agent: NewChatAgent, text: String,
                   model: String? = nil, thinking: String? = nil, split: WorkSplit? = nil,
                   openInWindow: Bool = true) async -> StartChatResult {
        if demoMode { return .failed(reason: "Demo data: nothing is started.") }
        let result = await client.startChat(workspaceId: workspaceId, agent: agent, text: text, model: model, thinking: thinking, split: split)
        if case .started(let sessionId) = result {
            AppLog.info("new chat started")
            if openInWindow { openWhenListed(sessionId: sessionId) }
        } else {
            AppLog.info("new chat not started")
        }
        return result
    }

    /// Opens the new chat once the list carries it: the list's key-set change calls `openListedWaiters`; the 15 s is a timeout only.
    func openWhenListed(sessionId: String) {
        if let s = sessions.first(where: { $0.key.hostSessionId == sessionId }) { open(s.key); return }
        awaitingList[sessionId]?.cancel()
        awaitingList[sessionId] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(15))
            guard !Task.isCancelled, let self, awaitingList.removeValue(forKey: sessionId) != nil else { return }
            AppLog.info("new chat not listed within 15s")
        }
    }

    func openListedWaiters() {
        for (id, timeout) in awaitingList {
            guard let s = sessions.first(where: { $0.key.hostSessionId == id }) else { continue }
            timeout.cancel()
            awaitingList[id] = nil
            open(s.key)
        }
    }
}

enum NewChatDemo {
    static func workspaces(now: Date = Date()) -> [NewChatWorkspace] {
        [
            NewChatWorkspace(id: "w1", repoName: "orchard", branch: "fix/retry-logic", title: "Checkout retries", lastActivityAt: now.addingTimeInterval(-300), defaultAgent: .claude),
            NewChatWorkspace(id: "w2", repoName: "lighthouse", branch: "main", title: "Rate limiter", lastActivityAt: now.addingTimeInterval(-7200), defaultAgent: .codex),
            NewChatWorkspace(id: "w3", repoName: "orchard", branch: "docs/api", lastActivityAt: now.addingTimeInterval(-86400), defaultAgent: .claude),
            NewChatWorkspace(id: "w4", repoName: "squeak", branch: "test/login-flake", title: "Fix flaky login test", lastActivityAt: now.addingTimeInterval(-86400 * 3), defaultAgent: .codex),
        ]
    }
}
