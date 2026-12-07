import AppKit
import Foundation
import Observation
import SqueakMacCore

/// The summary of a chat being continued in a new thread, while the person edits it.
struct NativeHandoffDraft: Equatable {
    var text: String
    var loading: Bool
    var failed = false
}

/// What the Squeak-run chats share across chats: the host's projects, the window's one-line notes, the handoff draft,
/// the warm gate. Everything about one chat (its record, card, queue, timeline) is that chat's `ChatView`, held by
/// `followers`.
@MainActor @Observable
final class NativeChatModel {
    /// A queued message being edited (held on the host), so it is released if the chat is left.
    var editingPendingId: String?
    /// A quiet line under the composer: a refusal in the host's own words, never a raw error.
    var note: String?
    var queueNote: String?
    /// "Continue in a new thread": the summary the person edits before the new thread starts; nil when not open.
    var handoff: NativeHandoffDraft?
    /// The host's projects, for the sidebar's "+" (a project row gets it only when the host runs chats there).
    var projects: [NativeProject] = [] { didSet { if projects != oldValue { onProjectsChanged?() } } }
    @ObservationIgnored var onProjectsChanged: (() -> Void)?
    /// The project a workspace is being made in (its "+" shows a spinner).
    var makingWorkspaceIn: String?
    /// The host rejected `allowEditsForChat`: the button stays hidden (kept across chats, cleared when the app restarts).
    var editsForChatUnsupported = false
    /// The chats warmed since this window opened them, once each per opening (`WarmGate`).
    @ObservationIgnored var warmGate = WarmGate()
    /// Bumped when a preset is recorded for the chat, so the model menu re-reads which preset it is on.
    var presetTick = 0
    /// One follow and one `ChatView` per chat, shared by every place that shows it; the app model never starts or ends one
    /// itself, and the first frame of a chat falls back to the cache it holds.
    let followers = ChatFollowers(log: { AppLog.timing($0) })
    /// What this Mac last held of each chat's log.
    var timelineCache: ChatTimelineCache { followers.cache }
}

extension AppModel {
    /// The controls of a chat Squeak runs itself; nil for every other source (and in demo runs, which touch no host).
    func nativeControls(for s: HostSession) -> (any NativeChatControls)? {
        s.source == .squeak ? nativeAdapter : nil
    }

    private func agentName(_ s: HostSession) -> String { s.agent == "codex" ? "Codex" : "Claude" }

    // MARK: Live

    /// Runs while a native chat is on screen (the `.chatView` modifier's task): claims the chat from `ChatFollowers`, which
    /// follows it through `ChatLive` (reads what the host knows, then the stream) into the chat's one `ChatView`. It ends
    /// with the task, so a chat that is not visible holds no connection.
    func runNativeChat(_ s: HostSession) async {
        let key = s.key
        AppLog.timing("chat mount \(Self.openState(self, key))")
        defer { AppLog.timing("chat unmount \(Self.openState(self, key))") }
        if demoMode {
            let claim = native.followers.claimStatic(
                key, info: DemoData.nativeInfo(for: s), card: DemoData.nativeCard(for: s), make: { Self.deadLive(s) })
            defer { claim.release() }
            if chatModels.isEmpty { chatModels = DemoData.chatModels }
            while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
            return
        }
        // A chat another place already follows is shared, not read again.
        if native.followers.live(for: key) == nil, let hid = Self.hostId(key) { nativeAdapter.invalidateRows(hostId: hid) }
        // Opening the chat warms its agent, once per opening; a host without the route (404) is ignored.
        if native.warmGate.shouldWarm(key) { Task { await nativeAdapter.warm(s) } }
        // A keep-alive every 30 minutes while the chat stays on screen (this task ends with it).
        let keepAlive = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(WarmGate.reopenAfter - 60))
                guard !Task.isCancelled, let self else { return }
                if native.warmGate.shouldWarm(key, now: Date().addingTimeInterval(60)) { await nativeAdapter.warm(s) }
            }
        }
        defer { keepAlive.cancel() }
        let claim = native.followers.claim(
            key, effect: { [weak self] change in self?.chatEffect(change, for: s) },
            make: { [weak self] in self?.makeLive(for: s) ?? Self.deadLive(s) })
        defer { claim.release() }
        if claim.fresh {
            Task { await refreshNativeRules(s) }
            Task { if chatModels.isEmpty { chatModels = await client.chatModels() } }
        }
        // The follow is run by the owner, not by this task: this place only holds the chat while it is on screen.
        while !Task.isCancelled { try? await Task.sleep(for: .seconds(3600)) }
    }

    /// The one follow of a chat (`ChatFollowers` runs it and routes what it says into the chat's `ChatView`).
    private func makeLive(for s: HostSession) -> ChatLive {
        let key = s.key
        return ChatLive(
            key: key, agent: agentName(s), source: NativeChatLiveSource(adapter: nativeAdapter, host: nativeHost, session: s),
            sync: ChatSync(key: key, source: NativeChatSyncSource(adapter: nativeAdapter, host: nativeHost, session: s), cache: native.timelineCache),
            log: { AppLog.timing($0) })
    }

    /// Only for a model that is gone, or a demo run: a follow that never runs.
    private static func deadLive(_ s: HostSession) -> ChatLive {
        let host = NativeHostClient(baseURL: URL(string: "http://127.0.0.1:1")!, tokenProvider: { nil })
        let adapter = NativeAdapter(host: host)
        let live = ChatLive(
            key: s.key, agent: "", source: NativeChatLiveSource(adapter: adapter, host: host, session: s),
            sync: ChatSync(key: s.key, source: NativeChatSyncSource(adapter: adapter, host: host, session: s)))
        live.close()
        return live
    }

    /// The chat's view for `key`, while any place holds the chat.
    func chat(_ key: SessionKey) -> ChatView? { native.followers[key] }

    /// What the log needs to read an open path: the chat, its follow, what is held and shown, the window gate, the first read.
    static func openState(_ m: AppModel, _ key: SessionKey) -> String {
        let live = m.native.followers.live(for: key)
        let tag = live.map(ChatFollowers.tag) ?? "-"
        return "key=\(key.hostSessionId.suffix(8)) live=\(tag) refs=\(m.native.followers.claimCount(for: key)) held=\(m.native.followers[key] != nil) last=\(m.lastChat == key) "
            + "turns=\(live?.sync.timeline.turns.count ?? m.timeline(for: key).turns.count) messages=\(m.messages.count) "
            + "windowVisible=\(m.windowVisible) ready=\(live?.sync.ready.description ?? "-")"
    }

    /// What a follow says beyond what its `ChatView` now holds: the timeline is mirrored for the open chat's page, and the
    /// rest are things only the app can do.
    private func chatEffect(_ change: ChatLive.Change, for s: HostSession) {
        switch change {
        case .timeline: showTimeline(s.key)
        case .nudgeBroker: Task { await broker.nudge() }
        case .observe(let o):
            switch o {
            case .message(let seq, let role): noteOptimistic(s.key) { $0.observe(message: seq, role: role) }
            case .status(let state): noteOptimistic(s.key) { $0.observe(status: state) }
            }
        case .reconnected: Task { await refreshNativeRules(s) }
        case .info, .card, .pending: break
        }
    }

    static func ms(since t0: ContinuousClock.Instant) -> Int { ChatLive.ms(since: t0) }

    static func hostId(_ key: SessionKey) -> String? { NativeSessionId(key: key)?.rawValue }

    func refreshNative(_ s: HostSession) async {
        guard let c = nativeControls(for: s) else { return }
        if let info = try? await c.info(for: s) { native.followers[s.key]?.adopt(info: info) }
        if let requests = try? await c.openRequests(for: s) { native.followers[s.key]?.show(requests: requests) }
        await refreshNativePending(s)
        await refreshNativeRules(s)
    }

    func refreshNativeRules(_ s: HostSession) async {
        guard let c = nativeControls(for: s) else { return }
        // nil (the host has no rules route, 404) hides the section; a failed read keeps what was last shown.
        do {
            let rules = try await c.rules(for: s)
            if let chat = native.followers[s.key], rules != chat.rules { chat.rules = rules }
        } catch {}
    }

    func nativeRemoveRule(_ s: HostSession, _ rule: NativeRule) {
        if demoMode { native.followers[s.key]?.rulesNote = "Demo data: nothing is removed."; return }
        guard let c = nativeControls(for: s) else { return }
        native.followers[s.key]?.rulesNote = nil
        Task { [weak self] in
            guard let self else { return }
            let r = await c.removeRule(s, ruleId: rule.id)
            switch r {
            case .done: break
            case .refused(let why), .failed(let why): native.followers[s.key]?.rulesNote = why
            }
            await refreshNativeRules(s)
        }
    }

    func refreshNativePending(_ s: HostSession) async {
        await native.followers[s.key]?.refreshPending()
    }

    // MARK: Cards

    func nativeCardAction(_ s: HostSession, _ work: @escaping (any NativeChatControls, NativeCard) async -> NativeActionResult) {
        guard let chat = native.followers[s.key], !chat.busy, let card = chat.card else { return }
        if demoMode { native.note = "Demo data: nothing is sent."; return }
        guard let c = nativeControls(for: s) else { return }
        chat.busy = true
        native.note = nil
        chat.retry = nil
        Task { [weak self] in
            guard let self else { return }
            let result = await work(c, card)
            chat.busy = false
            switch result {
            case .done:
                beginOptimistic(s.key, native: true, answeringBlocked: true)
                // The stream's request-resolved clears the card; clear it now too so a double press can't answer twice.
                if chat.card?.id == card.id { chat.clearCard() }
            case .refused(let reason):
                native.note = reason
                await refreshNative(s)
            case .failed(let reason):
                native.note = reason
                chat.retry = { [weak self, weak chat] in chat?.retry = nil; self?.nativeCardAction(s, work) }
                await refreshNative(s)
            }
        }
    }

    func nativeAllow(_ s: HostSession) {
        nativeCardAction(s) { c, card in await c.respond(requestId: card.id, allow: true, message: nil, answers: nil) }
    }

    /// Allow this request and keep an allow rule for the chat. A host that refuses answers with its own sentence.
    func nativeAllowForSession(_ s: HostSession) {
        nativeCardAction(s) { c, card in
            let r = await c.allowForSession(requestId: card.id)
            if r == .done { await self.refreshNativeRules(s) }
            return r
        }
    }

    /// Allow this edit and every edit for the rest of the chat. A host without it hides the button and the request is
    /// allowed once, so the person is never left stuck on the card.
    func nativeAllowEditsForChat(_ s: HostSession) {
        nativeCardAction(s) { c, card in
            let r = await c.allowEditsForChat(requestId: card.id)
            if case .refused = r {
                await MainActor.run { self.native.editsForChatUnsupported = true }
                return await c.respond(requestId: card.id, allow: true, message: nil, answers: nil)
            }
            if r == .done { await self.refreshNativeRules(s) }
            return r
        }
    }

    /// Deny, with what the person typed ("tell it what to do instead") when there is something.
    func nativeDeny(_ s: HostSession, message: String? = nil) {
        let text = message?.trimmingCharacters(in: .whitespacesAndNewlines)
        nativeCardAction(s) { c, card in await c.respond(requestId: card.id, allow: false, message: text?.isEmpty == false ? text : nil, answers: nil) }
        if text?.isEmpty == false { setDraft("") }
    }

    /// Approve = allow, then leave plan mode for Accept edits unless the chat was already moved elsewhere.
    func nativeApprovePlan(_ s: HostSession) {
        let current = native.followers[s.key]?.info?.permissionMode ?? "plan"
        nativeCardAction(s) { c, card in
            let result = await c.respond(requestId: card.id, allow: true, message: nil, answers: nil)
            if result == .done, let next = NativeModes.modeAfterPlanApproval(current: current) {
                _ = await c.setMode(s, to: next)
                await MainActor.run { self.native.followers[s.key]?.modeOverride = NativeModes.composerMode(next) }
            }
            return result
        }
    }

    /// Keep planning = deny, with the person's words when they typed some.
    func nativeKeepPlanning(_ s: HostSession, message: String? = nil) {
        let text = message?.trimmingCharacters(in: .whitespacesAndNewlines)
        let reply = text?.isEmpty == false ? text! : NativeCards.keepPlanningMessage
        nativeCardAction(s) { c, card in await c.respond(requestId: card.id, allow: false, message: reply, answers: nil) }
        if text?.isEmpty == false { setDraft("") }
    }

    /// An option (or, with `other`, the person's own words) answers the current question; the last answer sends.
    func nativeAnswer(_ s: HostSession, option index: Int?, other: String? = nil) {
        guard let chat = native.followers[s.key], var flow = chat.flow, let card = chat.card, !flow.isComplete else { return }
        let q = card.questionModels.indices.contains(flow.index) ? card.questionModels[flow.index] : card.question ?? QuestionCardModel(question: "", options: [])
        let value: String
        if let other, !other.isEmpty { value = other }
        else if let index, q.options.indices.contains(index) { value = q.options[index].title }
        else { return }
        if !flow.answer(value) { chat.flow = flow; return }
        chat.flow = flow
        let answers = flow.json
        nativeCardAction(s) { c, card in await c.respond(requestId: card.id, allow: true, message: nil, answers: answers) }
    }

    // MARK: Controls

    func nativeSetMode(_ s: HostSession, _ mode: ComposerMode) {
        if demoMode { native.followers[s.key]?.modeOverride = mode; return }
        guard let c = nativeControls(for: s) else { return }
        native.followers[s.key]?.modeOverride = mode
        native.note = nil
        Task { [weak self] in
            guard let self else { return }
            let r = await c.setMode(s, to: NativeModes.permissionMode(mode))
            switch r {
            case .done: await refreshNative(s); native.followers[s.key]?.modeOverride = nil
            case .refused(let why), .failed(let why): native.note = why; native.followers[s.key]?.modeOverride = nil
            }
        }
    }

    /// `preset` (picked from the menu's Presets section): its split goes with the chat's next message, and is remembered
    /// so the menu can say which preset the chat is on, or Custom once it is edited away.
    func nativeSetModel(_ s: HostSession, modelId: String, effort: String?, preset: (ChatPreset, ChatSetup)? = nil) {
        if demoMode { native.note = "Demo data: nothing is changed."; return }
        guard let c = nativeControls(for: s) else { return }
        native.note = nil
        Task { [weak self] in
            guard let self else { return }
            let r = await c.setModel(s, model: modelId, effort: effort, split: preset.map { $0.1.split })
            if case .refused(let why) = r { native.note = why }
            if case .failed(let why) = r { native.note = why }
            if case .done = r, let preset { ChatSplitStore().applied(preset.0, setup: preset.1, chat: s.key.stringValue); native.presetTick += 1 }
            if case .done = r, let preset, let pond = s.pondId, !pond.isEmpty,
               let remembered = ModelControl.remembered(afterChatChange: preset.0, agent: NewChatAgent(rawValue: s.agent ?? "") ?? .claude, setup: preset.1) {
                await rememberModelSetup(projectId: pond, remembered)
            }
            await refreshNative(s)
        }
    }

    func nativeInterrupt(_ s: HostSession) async {
        if demoMode { native.note = "Demo data: nothing is stopped."; return }
        guard let c = nativeControls(for: s) else { return }
        let r = await c.interrupt(s)
        // Stopped: the Mac's own "working from the press" must not outlive the stop (a stop before the host's first word).
        if case .done = r { endOptimistic(s.key) }
        if case .refused(let why) = r { native.note = why }
        if case .failed(let why) = r { native.note = why }
    }

    /// "Keep waiting" on the stall strip: the host restarts the stall clock; the next row drops the strip.
    func nativeKeepWaiting(_ s: HostSession) async {
        if demoMode { native.note = "Demo data: nothing changes."; return }
        guard s.source == .squeak, let id = NativeSessionId(session: s) else { return }
        do { try await nativeHost.keepWaiting(id: id) } catch { native.note = "Couldn't tell Squeak to keep waiting." }
    }

    /// "Try again" on the failure notice: the host resends the last message unless the agent already answered it.
    func nativeRetry(_ s: HostSession) async {
        if demoMode { native.note = "Demo data: nothing is sent."; return }
        guard let c = nativeControls(for: s) else { return }
        let r = await c.retry(s)
        switch r.result {
        case .done: if !r.resent { native.note = NativeChatNotice.alreadyAnswered }
        case .refused(let why), .failed(let why): native.note = why
        }
        await refreshNative(s)
    }

    /// Opens the summary for editing: the host's cheap model writes it; if it cannot, the field opens empty with a sentence.
    func nativeBeginHandoff(_ s: HostSession) async {
        if demoMode { native.note = "Demo data: no duck is started."; return }
        guard let c = nativeControls(for: s) else { return }
        native.handoff = NativeHandoffDraft(text: "", loading: true)
        let text = await c.handoffDraft(s)
        guard native.followers[s.key] != nil, native.handoff != nil else { return }
        native.handoff = NativeHandoffDraft(text: text ?? "", loading: false, failed: text == nil)
    }

    /// Starts the linked thread with the edited summary as its first message, and opens it.
    func nativeFinishHandoff(_ s: HostSession, text: String) async {
        guard let c = nativeControls(for: s) else { return }
        native.handoff?.loading = true
        let r = await c.handoff(s, summary: text)
        switch r.result {
        case .done:
            native.handoff = nil
            if let id = r.newId { openWhenListed(sessionId: NativeAdapter.keyPrefix + id) }
        case .refused(let why), .failed(let why):
            native.handoff?.loading = false
            native.note = why
        }
    }

    func nativeCompact(_ s: HostSession) async {
        if demoMode { native.note = "Demo data: nothing is compacted."; return }
        guard let c = nativeControls(for: s) else { return }
        let r = await c.compact(s)
        // Never silent: a refusal (busy, nothing to compact) or a failure says why.
        if case .refused(let why) = r { native.note = "Couldn't compact: \(why)" }
        if case .failed(let why) = r { native.note = "Couldn't compact: \(why)" }
        await refreshNative(s)
    }

    // MARK: Queue

    func nativeDeleteQueued(_ s: HostSession, _ id: String) async -> Bool {
        guard let c = nativeControls(for: s) else { return false }
        native.queueNote = nil
        let r = await c.removeQueued(s, queueId: id)
        await refreshNativePending(s)
        if case .done = r { return true }
        if case .refused(let why) = r, !hideRefusedControls(why, id: id, in: s) { native.queueNote = why }
        if case .failed(let why) = r { native.queueNote = why }
        return false
    }

    /// Edit starts: the host holds the message, so nothing sends it while its words change.
    func nativeHoldQueued(_ s: HostSession, _ id: String) async -> Bool {
        guard let c = nativeControls(for: s) else { return false }
        native.queueNote = nil
        let r = await c.holdQueued(s, queueId: id, held: true, text: nil)
        if case .done = r { native.editingPendingId = id; await refreshNativePending(s); return true }
        if case .refused(let why) = r, !hideRefusedControls(why, id: id, in: s) { native.queueNote = why }
        if case .failed(let why) = r { native.queueNote = why }
        return false
    }

    /// Edit ends: Save keeps the new words (and releases the hold); Cancel releases it with the old ones.
    func nativeReleaseQueued(_ s: HostSession, _ id: String, text: String?) async -> Bool {
        guard let c = nativeControls(for: s) else { return false }
        let r = await c.holdQueued(s, queueId: id, held: false, text: text)
        if native.editingPendingId == id { native.editingPendingId = nil }
        await refreshNativePending(s)
        if case .done = r { return true }
        if case .refused(let why) = r, !hideRefusedControls(why, id: id, in: s) { native.queueNote = why }
        if case .failed(let why) = r { native.queueNote = why }
        return false
    }

    /// The host said the card is not this person's to change (403): its Withdraw, Edit and Send now go and stay gone,
    /// with no note, so nothing repeats an error. True when that was the answer.
    private func hideRefusedControls(_ why: String, id: String, in s: HostSession) -> Bool {
        guard NativeQueueNote.isNotYours(why) else { return false }
        native.followers[s.key]?.updatePending { $0.hideControls(id: id) }
        return true
    }

    func nativeSteerQueued(_ s: HostSession, _ id: String) async {
        guard let c = nativeControls(for: s) else { return }
        native.queueNote = nil
        let r = await c.steerQueued(s, queueId: id)
        if case .refused(let why) = r, !hideRefusedControls(why, id: id, in: s) { native.queueNote = NativeQueueNote.steerRefused(why, agent: agentName(s)) }
        if case .failed(let why) = r { native.queueNote = why }
        await refreshNativePending(s)
    }

    /// "Send now" on a steer waiting for a helper: the host stops the helper and starts the words.
    func nativeSendSteerNow(_ s: HostSession, _ id: String) async {
        guard let c = nativeControls(for: s) else { return }
        native.queueNote = nil
        let r = await c.sendSteerNow(s, itemId: id)
        if case .refused(let why) = r { native.queueNote = why }
        if case .failed(let why) = r { native.queueNote = why }
        await refreshNativePending(s)
    }

    // MARK: New chat

    func nativeProjects() async -> [NativeProject]? {
        if demoMode { return DemoData.nativeProjects }
        return try? await nativeHost.projects()
    }

    /// The Duck roles a Pond offers; none when the daemon cannot say (the chip is then not drawn).
    func nativeRoles(projectId: String) async -> [DuckRole] {
        if demoMode { return [] }
        return (try? await nativeHost.roles(projectId: projectId))?.roles ?? []
    }

    /// The setup a Pond last started a Duck with (the daemon's, not the Mac's); nil when none or the host cannot say.
    func nativeModelSetup(projectId: String) async -> RememberedSetup? {
        if demoMode { return nil }
        return (try? await nativeHost.modelSetup(projectId: projectId)) ?? nil
    }

    /// Tells the host what the Pond's next Duck should default to. Best effort: a failure only means the default stays as it was.
    func rememberModelSetup(projectId: String, _ setup: RememberedSetup) async {
        if demoMode { return }
        try? await nativeHost.rememberModelSetup(projectId: projectId, setup)
    }

    @discardableResult
    func refreshNativeProjects() async -> Bool {
        guard !demoMode else { return publishIfChanged(native, \.projects, DemoData.nativeProjects) }
        guard let list = await nativeProjects() else { return false }
        let changed = publishIfChanged(native, \.projects, list)
        // The sidebar groups Main chats and names the branch by these.
        if changed { inputsChanged() }
        return changed
    }

    /// The sidebar's project list: every 2 s while it changes, every 10 s once it settles, not at all while hidden.
    func pollNativeProjects() async {
        guard !demoMode else { return }
        await PollLoop.run(gate: pollGate, base: { 2 }, max: 10) { await self.refreshNativeProjects() }
    }

    /// Workspaces setting up, setup failures and run scripts: briskly while one sets up, lazily (up to a minute) otherwise.
    func pollNativeWorkspaces() async {
        await PollLoop.run(gate: pollGate, base: { WorkspaceLifecycle.pollInterval(self.git.workspaces) }, max: 60) {
            await self.refreshNativeWorkspaces()
        }
    }

    /// Makes a bird-named worktree in a project through the host, then opens New thread on it. A
    /// failure opens New thread on the pond with the reason in a plain sentence, so nothing is lost.
    func nativeMakeWorkspace(projectId: String, from source: NativeWorkspaceSource? = nil, prompt: String? = nil) {
        // The "+" next to a pond: the New branch page makes it.
        if source == nil, prompt == nil { openNewBranch(projectId: projectId); return }
        guard native.makingWorkspaceIn == nil else { return }
        if demoMode { NewChatController.shared.show(nativePreset: NativeSheetPreset(projectId: projectId, error: "Demo data: no stream is made.")); return }
        native.makingWorkspaceIn = projectId
        Task { [weak self] in
            guard let self else { return }
            var preset = NativeSheetPreset(projectId: projectId, text: prompt)
            do {
                if let source {
                    let made = try await nativeHost.createWorkspace(projectId: projectId, from: source)
                    preset.workspaceId = made.workspace.id
                    preset.text = made.prompt
                } else {
                    preset.workspaceId = try await nativeHost.createWorkspace(projectId: projectId).id
                }
                AppLog.info("native workspace made")
            } catch {
                preset.error = NativeWorkspaceMaking.problem(error)
            }
            native.makingWorkspaceIn = nil
            NewChatController.shared.show(nativePreset: preset)
        }
    }

    func nativeWorkspaces(projectId: String) async -> [NativeWorkspace] {
        if demoMode { return [] }
        return (try? await nativeHost.workspaces(projectId: projectId)) ?? []
    }

    func nativeCloneProject(url: String, name: String? = nil) async -> (NativeProject?, String?) {
        if demoMode { return (nil, "Demo data: nothing is cloned.") }
        do { return (try await nativeHost.cloneProject(url: url, name: name), nil) }
        catch let e as NativeHostError { return (nil, e.reason) }
        catch { return (nil, "Squeak couldn't clone that repository") }
    }

    func nativeAddProject(path: String, name: String? = nil) async -> (NativeProject?, String?) {
        if demoMode { return (nil, "Demo data: no folder is added.") }
        do { return (try await nativeHost.addProject(rootPath: path, name: name), nil) }
        catch let e as NativeHostError { return (nil, e.reason) }
        catch { return (nil, "Squeak couldn't add that folder") }
    }

    /// A deliberate press of Start chat. Never retried: the first message is what creates the chat.
    /// Selects a chat the host started on the person's behalf (a review on its own model) once the catalog lists it.
    func openStartedChat(hostSessionId id: String) async {
        let hostId = NativeAdapter.keyPrefix + id
        await broker.refresh()
        let end = Date().addingTimeInterval(5)
        while Date() < end {
            if let s = sessions.first(where: { $0.key.hostSessionId == hostId }) { open(s.key); return }
            try? await Task.sleep(for: .milliseconds(200))
        }
    }

    /// The one way a chat this Mac just started joins the window, whichever control started it (the New duck page's
    /// Stream or Main start, or a Pond start): the host's own row stands in (`startedChats`) until the catalog lists it,
    /// it joins the broker's catalog now (a refresh already running when the host made it never lists it) so its
    /// transcript is read and the sidebar and tabs show it, and the person's first message shows at once.
    func adoptStarted(_ s: NativeSession, firstMessage: String?) async -> SessionKey {
        let stand = NativeAdapter.started(s)
        rememberStarted(stand)
        await broker.adopt(stand, adapterId: nativeAdapter.id)
        await broker.echo(firstMessage ?? "", to: stand.key)
        await broker.refresh()
        return stand.key
    }

    func startNativeChat(_ spec: NativeNewSession) async -> (SessionKey?, String?) {
        if demoMode { return (nil, "Demo data: nothing is started.") }
        do {
            let s = try await nativeHost.createSession(spec)
            AppLog.info("native chat started")
            let key = await adoptStarted(s, firstMessage: spec.text)
            // Open it now: the host's own row stands in (`startedChats`) until the catalog lists it, and its tab joins
            // the strip at once, so the strip never shows the old set without it.
            open(key)
            return (key, nil)
        } catch let e as NativeHostError {
            HeresayBridge.trouble()
            if case .uncertain = e { return (nil, "\(e.reason) Check the sidebar before starting it again.") }
            return (nil, e.reason)
        } catch {
            HeresayBridge.trouble()
            return (nil, "Squeak couldn't start the chat")
        }
    }
}
