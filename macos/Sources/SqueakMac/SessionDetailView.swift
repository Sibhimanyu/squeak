import AppKit
import SqueakIcons
import SqueakMarkup
import SqueakMacCore
import SwiftUI

// MARK: - Detail

struct DetailView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        Group {
            if model.focus.page == .usage {
                UsageDetailView()
            } else if let s = model.selectedSession, DockStore.shared.threads.isDocked(s.key.stringValue) {
                let zone = DockStore.shared.threads.zone(of: s.key.stringValue)
                VStack(spacing: Space.s) {
                    Text("This duck is in the \(zone.title.lowercased()) panel.").font(Typo.body).foregroundStyle(Theme.muted)
                    Button("Move it back here") { DockStore.shared.moveThread(s.key.stringValue, to: .centre) }
                        .buttonStyle(.squeakPlain).font(Typo.label).foregroundStyle(Theme.ink)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let s = model.selectedSession {
                SessionDetail(session: s).id(s.key)
            } else if let key = model.lastChat {
                pick(StartedChats.staleNote(for: key))
            } else if !model.isConnected && model.health != nil {
                VStack(spacing: Space.m) {
                    ConnectionNotice().frame(maxWidth: 460)
                    Text("Drafts are saved on this Mac and never sent on their own after reconnecting.")
                        .font(Typo.meta).foregroundStyle(Theme.subtle)
                }
                .padding(Space.xl)
            } else {
                DashboardPage().screen("Dashboard")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private func pick(_ note: String?) -> some View {
        VStack(spacing: Space.m) {
            DuckMark(width: 48)
            Text("Pick a chat").font(Typo.heading).foregroundStyle(Theme.muted)
            if let note {
                Text(note).font(Typo.body).foregroundStyle(Theme.subtle).multilineTextAlignment(.center).frame(maxWidth: 320)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The reason Squeak cannot reach its service, with the fix, in one quiet card.
struct ConnectionNotice: View {
    @Environment(AppModel.self) private var model
    var compact = false

    var body: some View {
        if let help = model.connectionHelp, model.health != nil {
            VStack(alignment: .leading, spacing: Space.xs) {
                HStack(spacing: 6) {
                    Circle().fill(Theme.offline).frame(width: 9, height: 9)
                    Text(model.connectionTitle).font(Typo.label)
                    Spacer()
                    Button("Check again") { model.recheck() }.controlSize(.small)
                }
                Text(help).font(Typo.body).foregroundStyle(Theme.muted)
                    .lineLimit(compact ? 2 : nil).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
            .padding(Space.m)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Radius.card))
            .overlay(RoundedRectangle(cornerRadius: Radius.card).strokeBorder(Theme.line))
        }
    }
}

/// One chat's page. This is the claim site: `.chatView` holds the chat's `ChatView` for as long as the page is mounted, and
/// every reader below it takes the chat from the environment.
struct SessionDetail: View {
    let session: HostSession

    var body: some View {
        SessionDetailContent(session: session).chatView(session)
    }
}

private struct SessionDetailContent: View {
    @Environment(\.chatView) private var chat
    let session: HostSession
    @Environment(AppModel.self) private var model
    @Environment(HistoryModel.self) private var historyModel
    @State private var focusToken = 0
    /// While a decision waits the composer is folded to one quiet button; this opens it.
    @State private var composerExpanded = false

    /// The page itself reads nothing that changes while a turn runs: the transcript, the bottom bar and the live row each read
    /// what they draw (`ChatTranscriptPane`, `ChatBottomBar`, `DockLiveSection`), and the polls live in `ChatPageTasks`.
    var body: some View {
        VStack(spacing: 0) {
            ChatOfflineBanner(session: session)
            // No context-meter row here: it would start the transcript below it, so text was cut in a hard line there instead of
            // fading in under the top area (2026-12-03).
            ChatTranscriptPane(session: session, focusToken: $focusToken, composerExpanded: $composerExpanded)
        }
        .onAppear { focusToken += 1 }
        .onReceive(NotificationCenter.default.publisher(for: .squeakFocusComposer)) { _ in composerExpanded = true; focusToken += 1 }
        .sheet(item: Bindable(historyModel).restoreAsk) { RestoreSheet(ask: $0) }
        .sheet(isPresented: Binding(get: { model.native.handoff != nil && chat != nil },
                                    set: { if !$0 { model.native.handoff = nil } })) {
            if let draft = model.native.handoff {
                HandoffSheet(draft: draft,
                             onStart: { text in Task { await model.nativeFinishHandoff(session, text: text) } },
                             onCancel: { model.native.handoff = nil })
            }
        }
        .background { ChatPageTasks(session: session) }
    }
}

/// The "not connected" card above the chat: the only thing in it that reads the connection.
private struct ChatOfflineBanner: View {
    @Environment(AppModel.self) private var model
    let session: HostSession

    var body: some View {
        if model.isOffline(for: session) {
            ConnectionNotice(compact: true).padding(.horizontal, 16).padding(.bottom, Space.s)
        }
    }
}

/// The page's polls, tasks, the fork shortcut: no pixels of its own. It reads `isWorking` (which the polls restart on) and
/// whether the chat is on screen, so those re-runs happen here and not in the transcript or the composer.
private struct ChatPageTasks: View {
    @Environment(\.chatView) private var chat
    @Environment(AppModel.self) private var model
    @Environment(\.workbenchVisible) private var workbenchVisible
    let session: HostSession

    private var facts: ChatPageFacts { ChatPageFacts(model: model, session: session, chat: chat) }
    /// Whether this chat is on screen: not under a page (`\.workbenchVisible`) and the window not hidden.
    private var active: Bool { workbenchVisible && model.windowVisible }

    var body: some View {
        let isNative = facts.isNative
        let isWorking = facts.dock.isWorking
        let liveInFlight = facts.liveInFlight
        ZStack {
            Color.clear
            // ⌘⌥↵ forks this chat at its latest turn.
            if isNative {
                Button("Fork this chat") { model.forkChat(session) }
                    .keyboardShortcut(.return, modifiers: [.command, .option])
                    .disabled(isWorking || liveInFlight)
                    .opacity(0).accessibilityHidden(true)
            }
        }
        // The chat's model, stuck state and background work, from the daemon, while the chat is on screen.
        .task(id: session.key.stringValue) {
            model.chatExtras = nil
            model.chatNote = nil
        }
        // Paused while the chat is covered by a page or the window is hidden; resumes (and reads at once) on show.
        .task(id: "extras-\(session.key.stringValue)-\(active)") {
            guard active else { return }
            // A Squeak chat has no daemon extras: its model and status ride the host's stream (no poll at all).
            guard ChatPolling.pollsExtras(isNative: isNative, hasHostId: session.hostSessionId != nil) else { return }
            while !Task.isCancelled {
                await model.refreshChatExtras(session)
                try? await Task.sleep(for: .seconds(3))
            }
        }
        // A Squeak chat's turns and what each changed (Edit, Fork, Restore, "N files changed"); read again when a turn ends.
        .task(id: "turns-\(session.key.stringValue)-\(isWorking)") {
            guard isNative else { return }
            await model.loadTurns(session)
        }
        // The turn's steps: read once on opening (a finished turn folds to "Worked · N steps"), and every 2 s while it works.
        .task(id: "\(session.key.stringValue)-\(isWorking)-\(active)") {
            if model.usesTimeline(session.key) || !active { return }
            await model.refreshActivity()
            guard ChatPolling.pollsActivity(usesTimeline: false, active: active, working: isWorking) else { return }
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(2))
                await model.refreshActivity()
            }
        }
    }
}

/// The transcript: the scroll view, its rows, the follow and paging state. The one child that reads the messages, the steps and the
/// paging, because it draws them; the dock under it (`ChatBottomBar`) is a sibling that does not.
private struct ChatTranscriptPane: View {
    @Environment(\.chatView) private var chat
    let session: HostSession
    @Binding var focusToken: Int
    @Binding var composerExpanded: Bool
    @Environment(AppModel.self) private var model
    @Environment(HistoryModel.self) private var historyModel
    /// What the dock's fade dissolves into: the window, or the zoom card's surface.
    @Environment(\.chatGround) private var ground
    /// Set inside a Duck chat card (the zoom): the transcript's text sits on the card's own 16 pt edge, like its header and composer.
    @Environment(\.zoomComposer) private var zoom
    @Environment(\.chatHidesDock) private var hidesDock
    /// Mirror of the follow model (`TranscriptFollow`, driven by `TranscriptScrollFollower`): the newest end is followed.
    @State private var atBottom = true
    /// Bumped to put the view back on the newest end: the jump button, or a message just sent.
    @State private var jumpToken = 0
    /// Something arrived while you were reading further up: the jump button says "New".
    @State private var newBelow = false
    /// The newest end has been on screen once: only then does reaching the top page older rows in (a chat that is
    /// still laying out must never page itself).
    @State private var reachedBottom = false
    /// Rows at or past this index arrived after the chat loaded: only those rise in, and only while following.
    @State private var liveFloor: Int?
    /// The same for a timeline chat, in turns: turns at or past this index arrived after the chat loaded.
    @State private var liveTurnFloor: Int?
    @State private var viewportHeight: CGFloat = 0
    /// The scroll view's width, read once; the column below is given exactly this (capped), never measured at ideal size.
    @State private var viewportWidth: CGFloat = 0
    /// The message that was first before an earlier page was asked for: kept in place when the page lands.
    @State private var keepAnchor: String?
    /// First rendered row (`TranscriptWindow`): only the newest rows are laid out, in a plain stack, so the bottom is exact.
    @State private var windowStart: String?
    @State private var topVisible = false

    private var facts: ChatPageFacts { ChatPageFacts(model: model, session: session, chat: chat) }
    private var agent: String { facts.agent }
    private var liveWorking: Bool { facts.liveWorking }
    private var liveInFlight: Bool { facts.liveInFlight }
    private var shownState: SessionState { facts.shownState }
    private var nativeCard: NativeCard? { facts.nativeCard }
    private var sendBlock: String? { facts.sendBlock }
    private var needsYouMessageID: String? { facts.needsYouMessageID }
    /// The dock, resolved once per change of its inputs (`ChatDockMemo`), not once per read.
    private var dock: ChatDock.Resolved { facts.dock }
    private var isWorking: Bool { dock.isWorking }
    /// The timeline's rows without its working row: the working row is drawn last, below the turn's steps.
    /// Computed once per change (`ChatRowsCache`), not once per read: the body asks for it many times.
    private var rows: [ChatTimeline.Row] { rowsCache.rows(messages: model.displayMessages, state: shownState) }
    private var rowsCache: ChatRowsCache { model.chatCaches.caches(for: session.key).rows }
    /// Ids, turn ids and attached pictures of `rows`, rebuilt only when the rows are (`RowDerivedCache`).
    private var derivedCache: RowDerivedCache { model.chatCaches.caches(for: session.key).derived }
    /// Per-message products the rows need (turn footers, lettered options), built once per change, not once per body pass.
    private var rowCache: TranscriptRowCache { model.chatCaches.caches(for: session.key).rowCache }
    /// What the turn's steps derive (listed steps, tracker, block, clock start): once per change of the steps, not per body pass.
    private var activityCache: ActivityDerivedCache { model.chatCaches.caches(for: session.key).activity }
    private var turn: TurnBlock { activityCache.block(model.activity, working: isWorking) }
    /// Where the running turn's steps sit: at the end, while it works. A finished turn's fold sits before its first agent
    /// message (`foldedTurns`).
    private func turnInsertIndex(in rows: [ChatTimeline.Row]) -> Int? {
        guard !turn.isEmpty else { return nil }
        if isWorking { return rows.count }
        // Another source's finished turn (Conductor's, a terminal's) keeps its steps listed before the first agent message.
        guard !isNative else { return nil }
        let lastUser = rows.lastIndex { if case .message(let m, _) = $0 { m.role == .user } else { false } }
        let from = (lastUser ?? -1) + 1
        guard from <= rows.count else { return rows.count }
        return rows[from...].firstIndex { if case .message(let m, _) = $0 { m.role == .assistant } else { false } } ?? rows.count
    }
    /// The turn a working chat is in: its newest message's.
    private var newestTurnId: String? {
        for m in model.displayMessages.reversed() { if let t = m.turnId { return t } }
        return nil
    }
    /// Each finished turn's fold, by the row it sits before. A Squeak chat's turns come from the host's record, the newest
    /// from the live feed when the record has not caught up. Folded; "Worked for 2m 4s · 14 steps" opens to the steps.
    private func foldedTurns(in rows: [ChatTimeline.Row]) -> [Int: (id: String, steps: [ActivityStep])] {
        guard isNative else { return [:] }
        return TurnFolding.folds(
            rows: derivedCache.derived(rows: rows, generation: rowsCache.generation).foldRows, newestTurn: newestTurnId, working: isWorking || chat?.pending.hasSteer == true, turnWork: model.turnWork, activity: model.activity)
    }
    private var isNative: Bool { session.source == .squeak }
    /// A Squeak chat's transcript is drawn from the host's timeline (`NativeTurnsContent`); the transcript and activity reads
    /// are only for other sources and for a host that has no timeline.
    private var usesTimelineView: Bool { isNative && model.usesTimeline(session.key) }
    /// The finished turn's "N files changed" (the host's checkpoints), on its fold.
    private var turnFilesLine: String? {
        guard isNative, !isWorking else { return nil }
        let hid = model.hostId(session)
        return NativeHistory.latestTurn(in: historyModel.turns(for: hid)).flatMap { NativeHistory.filesChangedLine($0.files) }
    }
    private func historyHandle(for m: ChatMessage) -> HistoryHandle? {
        guard isNative, m.role == .user, let hid = model.hostId(session),
              let turn = NativeHistory.turn(forMessageId: m.id, in: historyModel.turns(for: hid)) else { return nil }
        return HistoryHandle(session: session, turn: turn, disabled: NativeHistory.disabledReason(working: isWorking || liveInFlight))
    }
    /// Cheap stand-in for the row ids (count, first, last): O(1) per body pass where `rows.map(\.id)` was O(n).
    private var rowsToken: RowsToken {
        let m = model.displayMessages
        return RowsToken(count: m.count, first: m.first?.id, last: m.last?.id)
    }
    private var firstMessageID: String? { model.displayMessages.first?.id }

    @ViewBuilder private var bottomBar: some View {
        // The Stage's card holds the one composer under the transcript: this page then draws the transcript alone.
        if hidesDock {
            Color.clear.frame(height: 0)
        } else {
            ChatBottomBar(session: session, viewportWidth: viewportWidth, focusToken: $focusToken, composerExpanded: $composerExpanded)
        }
    }

    // MARK: Transcript

    @ViewBuilder
    var body: some View {
        if case .unsupported(let why) = session.capabilities.readTranscript {
            note(.eyeOff, "Can't show this conversation", why)
        } else if model.transcriptPhase == .loading {
            ChatLoadingBody(session: session, retry: { Task { await chat?.sync?.open() } })
                .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
        } else if rows.count == 1, rows[0] == .empty {
            note(.messageSquareText, "No messages yet", "Send one below to start. Messages appear here as the agent and you exchange them.")
                .safeAreaInset(edge: .bottom, spacing: 0) { bottomBar }
        } else {
            Group {
                ScrollView {
                    // A Squeak chat's turns are a LazyVStack: only the rows near the viewport exist, so a scroll frame's graph update,
                    // layout and hit test cost a screenful, not the whole chat (measured on a 2,000-event chat: p50 31 ms a frame
                    // as a plain stack, 0.4 ms lazy). Any other source keeps a plain VStack of its bounded window, whose layout is
                    // exact. The top sentinel sits in a one-child lazy stack, because only that reports visibility.
                    TranscriptStack(lazy: usesTimelineView) {
                        LazyVStack(alignment: .leading, spacing: 0) {
                            EarlierRow(paging: model.paging, kind: zoom != nil && earlierKind == .start ? .none : earlierKind, onLoad: { pageUp() })
                                .onAppear { topVisible = true; pageUp() }
                                .onDisappear { topVisible = false }
                        }
                        if usesTimelineView { timelineTurns() } else { turnAndRows() }
                        if nativeCard != nil {
                            // A Squeak chat's request is pinned above the composer (the dock), never lost in the scroll.
                        } else if let display = model.askCardDisplay(for: session.key) {
                            AskCard(
                                ask: display.ask, framed: true, canSend: sendBlock == nil && model.isReachable(session) && display.phase == .live,
                                onSend: { form in await model.answer(form, for: session.key) }, result: display.outcome,
                                answeredElsewhere: display.phase == .answeredElsewhere
                            )
                            .padding(.top, ChatSpacing.turnToMessage)
                            .id(display.ask.toolUseId)
                        } else if !isNative, ApprovalWait.isWaiting(state: session.state, awaitingApproval: session.awaitingApproval, hasQuestionCard: false) {
                            approvalCard.padding(.top, ChatSpacing.turnToMessage).arrivalRise(true).id("approval")
                        }
                    }
                    // Text sits 20 pt inside the composer's edges (a 720 pt column inside the composer's 760).
                    .padding(.horizontal, zoom == nil ? CGFloat(Tokens.Workbench.transcriptTextInset) + Metrics.readingInset : CGFloat(ChatMetrics.edgeInset))
                    .modifier(TranscriptColumnWidth(container: viewportWidth, cap: CGFloat(ContentColumn.frameMax(available: Double(viewportWidth)))))
                    .padding(.top, zoom == nil ? 44 : 16)
                    // At least the dock fade's height, so the last message is fully readable when scrolled to the end.
                    .padding(.bottom, TranscriptBottomInset.value(base: Space.l, pillShown: WorkbenchNav.attention(model) != nil))
                    // Short chats sit on the composer: the content is at least as tall as the scroll view, whose measured height already excludes the dock inset.
                    // In the zoom the transcript is top-anchored in the card: a short chat reads from the header down.
                    .frame(maxWidth: .infinity, minHeight: TranscriptMinHeight.value(viewport: viewportHeight), alignment: zoom == nil ? .bottom : .top)
                    // The follow model (TranscriptFollow): keeps the newest end in view while the reader is on it, never moves them otherwise.
                    .background(TurnJumpDriver(chat: session.key.stringValue, rows: usesTimelineView
                        ? model.timeline(for: session.key).turns.map { ChatTurnJump.Row(id: $0.id, turnId: $0.turnId) } : []))
                    .background(TranscriptFollowDriver(
                        jumpToken: jumpToken, holdPlace: keepAnchor != nil, memoryKey: session.key.stringValue,
                        firstRow: memoryRows.first, lastRow: memoryRows.last,
                        onPlaced: { newBelow in if newBelow { self.newBelow = true } },
                        onFollowChange: { followChanged($0) }))
                }
                .onGeometryChange(for: CGSize.self) { $0.size } action: { size in
                    setHeight(&viewportHeight, size.height)
                    if abs(size.width - viewportWidth) > 0.5 { viewportWidth = size.width }
                }
                // A 28pt fade at the top where the newest-anchored transcript runs under the tabs.
                // An overlay, not a mask: a mask composites the whole scrolling content offscreen on every frame.
                .overlay(alignment: .top) { topFade.allowsHitTesting(false).accessibilityHidden(true) }
                // The scroll-to-newest control floats above the dock; thread navigation reserves room inside it.
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    bottomBar.overlay(alignment: .top) { jumpButton() }
                        // Text dissolves into the dock instead of being cut: the background fading in over the last 48 pt.
                        .background(alignment: .top) {
                            LinearGradient(colors: [ground.opacity(0), ground], startPoint: .top, endPoint: .bottom)
                                .frame(height: CGFloat(Tokens.Workbench.dockFadeHeight))
                                .offset(y: -CGFloat(Tokens.Workbench.dockFadeHeight))
                                .allowsHitTesting(false).accessibilityHidden(true)
                        }
                }
                .onChange(of: model.transcriptPhase, initial: true) { _, _ in markLive() }
                .onChange(of: model.paging.known) { _, _ in markLive() }
                .onChange(of: session.key) { _, _ in liveFloor = nil; liveTurnFloor = nil; markLive() }
                .onChange(of: rowIDs.isEmpty) { _, empty in
                    // Rows arriving into an empty chat start the window at the newest rows, never at a stale row.
                    if !empty { windowStart = nil; keepAnchor = nil }
                }
                .onChange(of: rowsToken, initial: true) { _, _ in
                    if keepAnchor != nil, TranscriptWindow.anchorToKeep(keepAnchor, rowIDs: rowIDs) == nil { keepAnchor = nil }
                }
                .onChange(of: rows.last?.id) { _, _ in
                    // Following needs nothing here: the scroll driver sees the content grow. A message just sent re-attaches.
                    let user = model.displayMessages.last?.role == .user
                    if atBottom { return }
                    if TranscriptPin.followsEnd(atBottom: false, lastIsUserMessage: user) { jumpToken += 1 } else { newBelow = TranscriptPin.marksNewBelow(atBottom: false, lastIsUserMessage: user) }
                }
                .onChange(of: session.key, initial: true) { _, k in PerfSignpost.begin(.chatFirstPaint); model.reportChatBottom(k, atBottom: atBottom) }
                .onChange(of: atBottom) { _, now in
                    guard now else { return }
                    newBelow = false
                    reachedBottom = true
                    if topVisible { pageUp() }
                }
                .onChange(of: firstMessageID) { _, _ in
                    // An earlier page landed in front: show it, and put the reader back on the row they were at.
                    if keepAnchor != nil { pageUp(fromHost: true) }
                }
                .onChange(of: model.paging.loading) { _, loading in
                    // Still at the top after a page (a short one): the next page is wanted too.
                    if TimelinePaging.wantsNextPage(topVisible: topVisible, paging: model.paging, holdingAnchor: keepAnchor != nil), !loading { pageUp() }
                }
                .task(id: keepAnchor) {
                    // The anchor only has to hold while the new rows are laid out.
                    guard keepAnchor != nil else { return }
                    try? await Task.sleep(for: .milliseconds(700))
                    if !Task.isCancelled, !model.paging.loading {
                        keepAnchor = nil
                        // A small page can leave the top in view: the next one is wanted now, not on the next scroll.
                        if TimelinePaging.wantsNextPage(topVisible: topVisible, paging: model.paging, holdingAnchor: false) { pageUp() }
                    }
                }
            }
        }
    }

    /// The chat's first and last row (turn) ids: what `ChatScrollMemory` saves a place against.
    private var memoryRows: (first: String?, last: String?) {
        if usesTimelineView {
            let turns = model.timeline(for: session.key).turns
            return (turns.first?.id, turns.last?.id)
        }
        let ids = rowIDs
        return (ids.first, ids.last)
    }

    private var rowIDs: [String] { derivedCache.derived(rows: rows, generation: rowsCache.generation).rowIDs }

    private var earlierKind: TranscriptWindow.EarlierKind {
        let ids = rowIDs
        return TranscriptWindow.earlierKind(
            rowCount: ids.count, hidden: TranscriptWindow.hasHidden(rowIDs: ids, start: windowStart), paging: model.paging)
    }

    /// The scroll driver's word on whether the newest end is followed. Reaching it once lets the top page older rows in.
    private func markLive() {
        if model.transcriptPhase != .loading, liveFloor == nil { liveFloor = rows.count }
        if model.transcriptPhase != .loading, liveTurnFloor == nil {
            liveTurnFloor = TurnFade.floor(held: model.timeline(for: session.key).turns.count, firstReadDone: model.paging.known)
        }
    }

    private func followChanged(_ following: Bool) {
        atBottom = following
        model.reportChatBottom(session.key, atBottom: following)
        if following { reachedBottom = true }
    }

    /// Writes a measured height only when it moved by more than half a point: a measurement that feeds the frame it
    /// measured would otherwise relayout on sub-point jitter forever.
    @discardableResult
    private func setHeight(_ slot: inout CGFloat, _ new: CGFloat) -> Bool {
        guard HeightGuard.shouldWrite(old: slot, new: new) else { return false }
        slot = new
        return true
    }

    @ViewBuilder private func turnAndRows() -> some View {
        let footers = footers
        let newestReply = MessageActionBarState.newestID(in: model.displayMessages, footers: footers)
        let rows = self.rows
        let insert = turnInsertIndex(in: rows)
        let turn = self.turn
        let folded = foldedTurns(in: rows)
        let newest = newestTurnId
        // The running turn's steps, split around the steers sent into it: before a steer's card above it, after it below.
        let liveSteers = isWorking ? steers(ofTurn: newest, in: rows) : []
        let runs = liveSteers.isEmpty ? [] : TurnFolding.split(steps: activityCache.listed(model.activity), at: liveSteers.map(\.at))
        let liveBlock = runs.last.map { TurnFolding.block(steps: $0, working: true) } ?? turn
        let derived = derivedCache.derived(rows: rows, generation: rowsCache.generation)
        let attached = derived.attached
        ForEach(indexedRows(rows, visible: TranscriptWindow.visible(rowIDs: derived.rowIDs, start: windowStart, turnIDs: derived.turnIDs))) { item in
            VStack(alignment: .leading, spacing: 0) {
                if let f = folded[item.index] {
                    FoldedTurnView(steps: f.steps, steers: steers(ofTurn: f.id, in: rows), filesLine: f.id == newest ? turnFilesLine : nil).padding(.bottom, ChatSpacing.turnToMessage)
                }
                if item.index == insert { TurnBlockView(block: turn, filesLine: turnFilesLine).padding(.bottom, ChatSpacing.turnToMessage) }
                if case .message(let m, _) = item.row, m.steered == true, m.turnId == newest, let n = liveSteers.firstIndex(where: { $0.at == m.at }), n < runs.count - 1 {
                    // Steps from before this steer stay listed (never folded under the person) above its card.
                    let before = TurnFolding.finished(steps: runs[n])
                    if !before.isEmpty { TurnBlockView(block: TurnBlock(folded: [], shown: before.folded), filesLine: nil, showsExpandAll: false).padding(.bottom, ChatSpacing.turnToMessage) }
                }
                rowView(item.row, footers: footers, newest: newestReply)
            }
            .arrivalRise(atBottom && item.index >= (liveFloor ?? Int.max))
            .padding(.top, item.index == 0 ? ChatSpacing.turnToMessage : ChatSpacing.messageToMessage)
            .id(item.row.id)
            .environment(\.attachedPictures, attached)
        }
        if insert == rows.count { TurnBlockView(block: liveBlock, filesLine: turnFilesLine).padding(.top, ChatSpacing.turnToMessage).environment(\.attachedPictures, attached) }
        // Steers the agent has not taken in yet: dimmed at the bottom; the transcript's row draws them solid once it has.
        if isNative, let chat {
            ForEach(chat.pending.inlineSteers) { card in
                SteerCard(text: card.text, state: .waiting(helper: card.waitingForHelper ? (card.helper ?? "helper") : nil), cwd: nil,
                          sendNow: card.canSendNow ? { await model.nativeSendSteerNow(session, card.id) } : nil)
                    .padding(.top, ChatSpacing.messageToMessage).id("steer-\(card.id)")
            }
        }
        // What the agent is writing right now; the persisted message replaces it.
        if isNative, let chat {
            StreamingRow(buffer: chat.stream) { text in
                rowView(.message(ChatMessage(id: "native-streaming", role: .assistant, text: text), muted: false))
            }
            .id("native-streaming")
        }
    }

    /// The open Squeak chat: one block per turn of the host's timeline, then what is not a turn yet (steers waiting, the text being written).
    @ViewBuilder private func timelineTurns() -> some View {
        let timeline = model.timeline(for: session.key)
        let feed = ChatFeed(timeline, pending: chat?.pending ?? NativePendingStack())
        let footers = footers
        let newestReply = MessageActionBarState.newestID(in: model.displayMessages, footers: footers)
        let attached = PictureLayout.attachedPaths(inTexts: timeline.turns.map(\.prompt))
        NativeTurnsContent(
            feed: feed, details: chat?.details ?? [:], me: nil, fadeFrom: liveTurnFloor, followsEnd: atBottom,
            renderKey: "\(needsYouMessageID ?? "-")|\(model.askCardDisplay(for: session.key) == nil)|\(sendBlock == nil && model.isReachable(session))",
            duck: zoom?.duck ?? model.duckTranscriptIdentity(session), hidingPrompt: zoom?.cardTitle,
            filesLine: { t in t.turnId != nil && t.turnId == timeline.turns.last?.turnId && !isWorking ? turnFilesLine : nil },
            stream: chat?.stream,
            message: { m in rowView(.message(m, muted: false), footers: footers, newest: newestReply) },
            queuedActions: { t in
                NativeQueuedRow(session: session, queuedId: t.queuedId, text: t.prompt, author: TimelineLabels.author(t.author, me: nil))
            }
        )
        .environment(\.attachedPictures, attached)
        // Only a steer the host holds that is no step of any turn here is drawn on its own.
        ForEach(feed.looseSteers) { card in
            SteerCard(text: card.text, state: .waiting(helper: card.waitingForHelper ? (card.helper ?? "helper") : nil), cwd: nil,
                      sendNow: card.canSendNow ? { await model.nativeSendSteerNow(session, card.id) } : nil)
                .padding(.top, ChatSpacing.messageToMessage).id("steer-\(card.id)")
        }
    }

    /// The steers sent into a turn, as their row's time and words, oldest first.
    private func steers(ofTurn id: String?, in rows: [ChatTimeline.Row]) -> [(at: Date, text: String)] {
        guard let id else { return [] }
        return rows.compactMap { row in
            if case .message(let m, _) = row, m.steered == true, m.turnId == id, let at = m.at { (at, m.text) } else { nil }
        }
    }

    private struct IndexedRow: Identifiable {
        let index: Int
        let row: ChatTimeline.Row
        var id: String { row.id }
    }

    private func indexedRows(_ rows: [ChatTimeline.Row], visible: Range<Int>) -> [IndexedRow] { visible.map { IndexedRow(index: $0, row: rows[$0]) } }

    /// The footers of the finished turns (elapsed, time, copy), by their last message's id.
    private var footers: [String: TurnFooter] { rowCache.footers(model.displayMessages, working: liveWorking) }

    @ViewBuilder private func rowView(_ row: ChatTimeline.Row, footers: [String: TurnFooter] = [:], newest: String? = nil) -> some View {
        if case .message(let m, let muted) = row {
            MessageRowView(
                message: m, agentName: agent, canOpenHost: model.openURL != nil, agentWorking: liveWorking,
                layout: choiceLayout(for: m, muted: muted),
                canAnswer: sendBlock == nil && model.isReachable(session), onChoose: choose, muted: muted,
                history: historyHandle(for: m), footer: footers[m.id], isNewest: m.id == newest
            )
            .equatable()
        }
    }

    private func choiceLayout(for m: ChatMessage, muted: Bool) -> ChoiceLayout? {
        guard !muted, m.id == needsYouMessageID, model.askCardDisplay(for: session.key) == nil else { return nil }
        return rowCache.choiceLayout(for: m)
    }

    @ViewBuilder private var topFade: some View {
        // A Duck page's chat starts below the subheader, which has its own hairline: a ground-coloured fade would be a grey
        // band across the Pond gradient there.
        if zoom != nil || WorkPaneActions.isDuckView(session) {
            Color.clear.frame(height: 0)
        } else {
            LinearGradient(colors: [Theme.bg, Theme.bg.opacity(0)], startPoint: .top, endPoint: .bottom).frame(height: 24)
        }
    }

    /// The reader reached the top: render older rows already loaded, else ask the host for the next page. Either way the
    /// row they were on stays put (`keepAnchor`). From the host (`fromHost`) the page has just landed in front.
    private func pageUp(fromHost: Bool = false) {
        guard reachedBottom, fromHost || !model.paging.loading else { return }
        let ids = rowIDs
        if usesTimelineView {
            // Every loaded turn is drawn; the next page goes above while the reader's place is held.
            if !fromHost, model.paging.canLoad, model.paging.known, let first = ids.first {
                keepAnchor = first
                model.loadEarlier()
            }
            return
        }
        if let e = TranscriptWindow.expanded(rowIDs: ids, start: windowStart) {
            keepAnchor = e.anchor
            windowStart = e.start
        } else if !fromHost, model.paging.canLoad, model.paging.known, !ids.isEmpty {
            let first = ids[TranscriptWindow.startIndex(rowIDs: ids, start: windowStart)]
            keepAnchor = first
            windowStart = first
            model.loadEarlier()
        }
    }

    private func note(_ symbol: LucideName, _ title: String, _ message: String) -> some View {
        VStack(spacing: Space.s) {
            Lucide(symbol, size: 28, color: Theme.subtle)
            Text(title).font(Typo.heading)
            Text(message).font(Typo.body).foregroundStyle(Theme.muted).multilineTextAlignment(.center)
        }
        .frame(maxWidth: 340)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /// A tool-permission block: Squeak cannot give it for a Conductor chat, so the card says where, with a link.
    /// No tool name, command or reason reaches the app today, so the card shows none (§8.2: never invent one).
    private var approvalCard: some View {
        ApprovalCardView(
            model: ApprovalCardModel(heading: WaitingKind.approval.words), agent: agent, actions: nil,
            unavailableNote: ApprovalWait.line,
            link: session.capabilities.openInHost.isSupported && (model.openURL != nil || model.demoMode)
                ? (title: "Open in \(model.openHostName ?? "app")", action: { model.openInHost() }) : nil)
    }

    private func choose(_ c: ChoiceCard) {
        guard sendBlock == nil, model.isReachable(session) else { return }
        let key = session.key
        Task { _ = await model.send(c.letter, to: key, answering: true) }
    }

    /// Back to the newest message in one click (or ⌘↓): a round button while the end of the chat is out of view, a
    /// "New" pill when something arrived meanwhile.
    private static let jumpGap: CGFloat = 16

    /// The button shows while the end of the chat is out of view (`atBottom` is `AtBottom`'s answer, the transcript's scroll geometry).
    private var jumpShown: Bool { !atBottom && !rows.isEmpty }

    private func jumpButton() -> some View {
        ZStack {
            if jumpShown {
                Button {
                    newBelow = false
                    jumpToken += 1
                } label: {
                    HStack(spacing: 6) {
                        Lucide(.chevronDown, size: 14, color: Theme.ink)
                        if newBelow { Text("New").font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.ink) }
                    }
                    .padding(.horizontal, newBelow ? 12 : 0)
                    .animation(Motion.standard, value: newBelow)
                    .frame(minWidth: 28, minHeight: 28)
                    .background(Theme.surfaceRaised, in: Capsule())
                    .overlay(Capsule().stroke(Theme.line))
                    .contentShape(Capsule())
                }
                .buttonStyle(.squeakPlain)
                .help("Jump to the newest message (⌘↓)")
                .accessibilityLabel(newBelow ? "New messages. Jump to the newest" : "Jump to the newest message")
                .keyboardShortcut(.downArrow, modifiers: [.command])
                .transition(Motion.pop)
            }
        }
        // Only the button's appearing and going is animated (by whether it shows), not the container or the follow state.
        .animation(Motion.standard, value: jumpShown)
        // Sits its own height plus a gap above the bar's real top edge (the overlay's top), whatever the bar holds.
        .alignmentGuide(.top) { $0[.bottom] + Self.jumpGap }
    }
}

/// The dock under the transcript: banners, queue, the pinned request and the composer. It reads the chat's status and the draft,
/// not the transcript or the steps, so an event in a working chat does not re-run it (the live row is `DockLiveSection`).
struct ChatBottomBar: View {
    @Environment(\.chatView) private var chat
    @Environment(PondsModel.self) private var pondsModel
    @Environment(AppModel.self) private var model
    /// Set only inside a Duck chat card (the zoom, a pinned tab): its composer says who the words go to.
    @Environment(\.zoomComposer) private var zoom
    @Environment(\.chatGround) private var ground
    let session: HostSession
    let viewportWidth: CGFloat
    @Binding var focusToken: Int
    @Binding var composerExpanded: Bool
    /// The Stage's prompt bar: only the zoom composer (its banners, queue and pinned request are the chat drawer's, and the
    /// bar's moment chips carry the decision); no column padding or ground of its own.
    var composerOnly = false
    /// The long queue/steer explanation shows until the first message sent mid-turn; a short line after.
    @AppStorage("queueSteerExplained") private var queueSteerExplained = false
    private var images: ImageTray { model.imageTray(for: session.key) }

    private var facts: ChatPageFacts { ChatPageFacts(model: model, session: session, chat: chat) }
    private var agent: String { facts.agent }
    private var isNative: Bool { facts.isNative }
    private var liveInFlight: Bool { facts.liveInFlight }
    private var nativeCard: NativeCard? { facts.nativeCard }
    private var ducklings: DucklingSet? { facts.ducklings }
    private var canStop: Bool { facts.canStop }
    private var needsYouMessageID: String? { facts.needsYouMessageID }
    private var usesTimelineView: Bool { isNative && model.usesTimeline(session.key) }
    private func stop() { facts.stop() }
    /// Stop on the stall strip acts on what is silent: the Duck's turn, or the one Duckling (its stop route).
    private func stopStalled(_ strip: StallStrip) -> () -> Void {
        guard case .duckling(let taskId) = strip.target else { return { stop() } }
        return { Task { _ = await model.stopDuckling(session: session, taskId: taskId) } }
    }

    /// An answer card or lettered options are waiting on the person and can still be answered.
    private var decisionPending: Bool {
        if let d = model.askCardDisplay(for: session.key) { return d.phase == .live }
        guard sendBlock == nil, model.isReachable(session), let id = needsYouMessageID,
              let m = model.displayMessages.first(where: { $0.id == id }) else { return false }
        return ChoiceLayout.make(m.text) != nil
    }

    private var composerFolded: Bool {
        ComposerFold.isFolded(decisionPending: decisionPending, expanded: composerExpanded, hasDraft: hasText || images.hasImages)
    }

    // MARK: Bottom bar: summary line and the floating composer

    @ViewBuilder var body: some View {
        if composerOnly {
            composer.padding(.horizontal, CGFloat(ChatMetrics.edgeInset)).padding(.vertical, 8)
        } else {
            fullBody
        }
    }

    private var fullBody: some View {
        VStack(alignment: .leading, spacing: 8) {
            // The progress tracker and the live row / next-attention pill: the one part that reads the steps.
            DockLiveSection(session: session)
            // The ducklings are the composer card's status line (`ducklingStatus`), not a bar of their own.
            if isNative, working, let loop = session.looping {
                LoopCard(loop: loop) { Task { await model.stopRetrying(sessionKey: session.key.hostSessionId) } }
            }
            if let strip = StallStrip.of(chatStatus: session.chatStatus, stall: model.chatExtras?.stalled, canKeepWaiting: isNative) {
                StuckCard(strip: strip, stop: stopStalled(strip), keepWaiting: { Task { await model.nativeKeepWaiting(session) } })
            }
            if ducklings == nil, let extras = model.chatExtras, working {
                if let loop = extras.looping, let key = extras.sessionKey {
                    LoopCard(loop: loop) { Task { await model.stopRetrying(sessionKey: key) } }
                }
                if !extras.background.isEmpty {
                    BackgroundStrip(extras: extras, crowded: extras.stalled != nil)
                }
            }
            if let note = model.chatNote {
                HStack(spacing: 8) {
                    Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.negative)
                    ReportProblemButton(problem: note, place: "Conversation", title: "Report")
                }
                .padding(.leading, 4)
            }
            // A very large chat: a calm offer, never a block. Compact first (it keeps the thread), else a fresh one.
            if isNative, NativeChatNotice.showsLarge(session) {
                ChatNoticeBar(text: NativeChatNotice.largeText(for: session), actions: [
                    (NativeChatNotice.compactTitle, { Task { await model.nativeCompact(session) } }),
                    (NativeChatNotice.continueTitle, { Task { await model.nativeBeginHandoff(session) } }),
                ])
            }
            // A message lost to a dropped connection: the host says so, and Try again resends it (never twice).
            if isNative, NativeChatNotice.showsRetry(session) {
                ChatNoticeBar(text: NativeChatNotice.retryText, actions: [
                    (NativeChatNotice.retryTitle, { Task { await model.nativeRetry(session) } }),
                ])
            }
            if isNative, let note = model.native.note {
                HStack(spacing: 8) {
                    Text(verbatim: note).font(Typo.meta).foregroundStyle(Theme.muted)
                    if let retry = chat?.retry { Button("Retry", action: retry).buttonStyle(.squeakPlain).font(Typo.meta.weight(.semibold)).foregroundStyle(Theme.ink) }
                }
                .padding(.leading, 4)
            }
            if session.source == .host {
                QueueStack(model: model, sessionId: session.key.hostSessionId, isWorking: working,
                           onEdit: { model.setDraft($0) })
            } else if isNative {
                NativeQueueSection(session: session, transcriptHoldsQueue: usesTimelineView)
            }
            // 27.12: a Needs-you row opened this chat; its question stays in view until the chat stops waiting.
            if let pinned = NeedsYouPin.visibleText(
                pinned: model.openedAsks[session.key.hostSessionId],
                hasLiveCard: nativeCard != nil || model.askCardDisplay(for: session.key)?.phase == .live,
                stillWaiting: model.deskGlance?.needsYou.contains { $0.key == session.key.hostSessionId && $0.ask?.trimmingCharacters(in: .whitespacesAndNewlines) == model.openedAsks[session.key.hostSessionId] } == true) {
                PinnedQuestionStrip(text: pinned)
            }
            if let card = nativeCard, !ThreadArchive.composerReplaced(session) { pinnedCard(card) }
            if ThreadArchive.composerReplaced(session) {
                // An archived thread is read-only: Unarchive stands where the composer was.
                HStack(spacing: 12) {
                    Text(ThreadArchive.readOnlyNote).font(Typo.body).foregroundStyle(Theme.muted)
                    Button("Unarchive") { model.archiveThread(session, archived: false) }
                        .buttonStyle(SecondaryButtonStyle())
                }
                .frame(maxWidth: .infinity, minHeight: Metrics.button + 16)
                .accessibilityElement(children: .combine)
            } else if composerFolded {
                Button { composerExpanded = true; focusToken += 1 } label: {
                    Text(ComposerFold.foldedTitle).font(Typo.label).foregroundStyle(Theme.muted)
                        .padding(.horizontal, Space.s).frame(height: Metrics.button).contentShape(Rectangle())
                }
                .buttonStyle(.squeakPlain)
                .accessibilityLabel(ComposerFold.foldedTitle)
            } else {
                composer
            }
            // The old "send / new line" hint row is gone; only a problem in words keeps a line.
            if !composerFolded {
                Group {
                    if let problem = problemNote {
                        ComposerHintLine(problem: problem, keys: [], help: destinationNote)
                    } else {
                        Color.clear.frame(height: 0)
                    }
                }
                    .task(id: model.serviceDown(session)) {
                        while model.serviceDown(session), !Task.isCancelled {
                            model.probeService()
                            try? await Task.sleep(for: .seconds(2.5))
                        }
                    }
            }
        }
        .onChange(of: decisionPending) { _, pending in if !pending { composerExpanded = false } }
        // In a Duck chat card the composer sits on the card's own column edges (the header's inset), on the card's surface.
        .padding(.horizontal, zoom == nil ? Metrics.readingInset : CGFloat(ChatMetrics.edgeInset))
        // The same column as the transcript above (`ContentColumn`): 780 centred, shrinking to fit beside a rail.
        .frame(maxWidth: zoom == nil ? CGFloat(ContentColumn.frameMax(available: Double(viewportWidth))) : .infinity)
        .padding(.top, 8)
        .padding(.bottom, zoom == nil ? 8 : 12)
        .frame(maxWidth: .infinity)
        .background { ground.ignoresSafeArea() }
    }

    /// The request the agent waits on, directly above the composer. A long plan scrolls inside its own box.
    @ViewBuilder private func pinnedCard(_ card: NativeCard) -> some View {
        let view = NativeNeedsYouCard(session: session, card: card, focusComposer: { composerExpanded = true; focusToken += 1 }).id(card.id)
        if card.kind == .plan { ScrollView { view }.frame(maxHeight: 340) } else { view }
    }

    // MARK: Composer

    private var sendBlock: String? { NativeChatNotice.sendBlock(session) }

    private var composerPhase: ComposerPhase {
        if let card = nativeCard {
            switch card.kind {
            case .approval: return .approval
            case .plan: return .plan
            case .question: return .question
            }
        }
        if let d = model.askCardDisplay(for: session.key), d.phase == .live { return d.ask.kind == .plan ? .plan : .question }
        if ApprovalWait.isWaiting(state: session.state, awaitingApproval: session.awaitingApproval, hasQuestionCard: false) { return .approval }
        if decisionPending { return .question }
        return working ? .working : .idle
    }

    /// The zoom's composer words (nil elsewhere): who the words go to, in the placeholder and one chip.
    private var zoomPlan: ZoomComposerPlan? {
        guard let zoom else { return nil }
        return ZoomComposerPlan(
            .init(
                mode: zoom.mode, duckName: zoom.duckName, phase: composerPhase,
                approvals: ComposerMode.chip(source: session.source, mode: isNative ? chat?.mode : nil), presentation: zoom.presentation,
                pondName: zoom.pondName, youName: pondsModel.myName, question: nativeCard?.question?.question ?? ""))
    }

    /// A Room post (a Member's zoom): the typed words go to the Room instead of the Duck's chat.
    private var roomPost: ((String) -> Void)? {
        guard let zoom, case .roomMention = zoom.mode else { return nil }
        return zoom.send
    }

    private var placeholder: String {
        if let plan = zoomPlan, problemNote == nil || roomPost != nil { return plan.placeholder }
        return ComposerPrompt.placeholder(
            agent: agent, workspace: model.sidebarTree.place(of: session.key)?.workspace.displayTitle, phase: composerPhase,
            readOnlyReason: sendBlock, offline: model.isOffline(for: session), waitingOnDuckling: session.turnOpen == true,
            duck: session.duckId == nil ? nil : model.composerDuckName(session))
    }

    /// A reason the chat cannot be answered right now, in the hint line's place.
    private var problemNote: String? {
        if let why = sendBlock { return "Can't reply here: \(why)" }
        if model.isOffline(for: session) { return "Not connected. Replies wait until Squeak's service is back." }
        if model.serviceDown(session) { return "Reconnecting to Squeak's service… Send tries again." }
        return nil
    }

    private var destinationNote: String {
        if let why = sendBlock { return "Can't reply here: \(why)" }
        if model.isOffline(for: session) { return "Not connected. Replies wait until Squeak's service is back." }
        if model.serviceDown(session) { return "Reconnecting to Squeak's service… Send tries again." }
        if working {
            return queueSteerExplained
                ? model.sendDefault.statusLine
                : model.sendDefault.mode == .steer
                    ? "↵ steers it into the turn \(agent) is running now. ⌘↵ queues it until the turn ends."
                    : "↵ queues it until \(agent) finishes this turn. ⌘↵ steers it into the turn now."
        }
        return "Replies go to \(session.source.replyDestination)."
    }

    /// While the agent is mid-turn a message is either queued behind the turn or steered into it.
    /// Claude's turn is also open while it waits on a foreground duckling (`session.turnOpen`): the chat reads as ready,
    /// but a message is queued or steered into that turn.
    private var working: Bool { liveInFlight || session.turnOpen == true }

    private var hasText: Bool { !model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    /// While a card waits the duck primary is on the card and Send is off (DESIGN.md §8.10).
    private var canSend: Bool {
        if roomPost != nil { return hasText }
        return nativeCard == nil && sendBlock == nil && model.isReachable(session) && (hasText || images.hasImages)
    }

    private func cardReply(_ text: String) {
        guard let card = nativeCard else { return }
        switch card.kind {
        case .approval: model.nativeDeny(session, message: text)
        case .plan: model.nativeKeepPlanning(session, message: text)
        case .question: model.nativeAnswer(session, option: nil, other: text); model.setDraft("")
        }
    }

    private var composer: some View {
        let editable = roomPost != nil || (sendBlock == nil && model.isReachable(session))
        return ChatComposerBox(
            text: Binding(get: { model.draft }, set: { model.setDraft($0) }),
            placeholder: placeholder, editable: editable, focusToken: focusToken,
            chatID: session.key.hostSessionId,
            tray: editable ? images : nil,
            canSend: canSend, working: working, agent: agent,
            sendHelp: session.capabilities.attachments.reason.map { "Send (↵). Attachments: \($0)" } ?? "Send (↵). Paste, drop or + attaches images",
            sendDefault: model.sendDefault,
            onSend: { send($0) },
            phase: composerPhase, canStop: canStop, onStop: stop,
            mode: ComposerMode.chip(source: session.source, mode: isNative ? chat?.mode : nil),
            onMode: isNative ? { model.nativeSetMode(session, $0) } : nil,
            cardReply: nativeCard == nil ? nil : { cardReply($0) },
            contextText: session.contextTokens.flatMap { t in session.contextLimit.flatMap { ContextFormat.tooltip(tokens: t, limit: $0) } } ?? ContextLeft.text(used: session.contextPercent),
            contextLow: UsageFormat.contextIsLow(session.contextPercent),
            contextUsed: session.contextPercent,
            contextPopover: session.contextPercent == nil ? nil : ContextFormat.Popover.make(
                tokens: session.contextTokens, limit: session.contextLimit, percent: session.contextPercent,
                canCompact: isNative && chat != nil, working: working,
                autoCompactAt: session.autoCompactAt),
            onCompact: isNative ? { Task { await model.nativeCompact(session) } } : nil,
            picker: pickerSource,
            pondId: pondsModel.key(of: session),
            status: ducklingStatus,
            folder: session.cwd,
            zoomPlan: zoomPlan
        ) {
            if let extras = model.chatExtras, session.hostSessionId != nil {
                ChatSetupLine(session: session, extras: extras, inline: true)
            } else if model.focus.access == .remote {
                // A remote pond has no agent or model to pick: the duck runs on the owner's Mac.
                Text(verbatim: pondsModel.chrome(key: model.focus.pond ?? "").runsOnLine).font(Typo.meta).foregroundStyle(Theme.subtle)
            } else if isNative {
                NativeModelMenu(session: session)
            }
        }
        // A chat that cannot save a picture says why on paste, instead of ignoring it.
        .onChange(of: session.capabilities.attachments, initial: true) { _, caps in images.unavailable = caps.isSupported ? nil : (caps.reason ?? "This chat can't take images.") }
    }

    /// The card's status line: this chat's ducklings (chips open as tabs, "+N" lists the rest), the ready line, and the quiet
    /// Stop while Claude's turn waits on one. Nil without ducklings; the line hides itself once the last chip has gone.
    private var ducklingStatus: AnyView? {
        guard let set = ducklings else { return nil }
        let key = session.key
        return AnyView(DucklingStatusLine(
            parentId: key.stringValue, set: set, readyLine: facts.readyLine,
            onStop: session.turnOpen == true ? { stop() } : nil,
            isOpen: { [model] d in model.isDucklingOpen(DucklingRef(session: key, taskId: d.id)) },
            open: { [model] d in model.openDucklingAnywhere(DucklingRef(session: key, taskId: d.id)) },
            cancelWait: { [model, session] d in Task { await model.cancelWait(d, in: session) } }))
    }

    /// `@` lists the chat's folder; `/` draws the daemon's list as served (built-ins first). A native chat asks for its
    /// own list; a chat whose host has no such list (404), and add-on chats, get the folder's list.
    private var pickerSource: ComposerPickerSource? {
        guard let cwd = session.cwd, !cwd.isEmpty else { return nil }
        let host = model.nativeHost, hostId = NativeSessionId(session: session)
        let native = isNative
        return ComposerPickerSource(
            folder: cwd,
            commands: {
                if native, let hostId, let list = try? await host.commands(sessionId: hostId) { return list }
                return (try? await host.commands(cwd: cwd)) ?? []
            },
            identity: session.key.hostSessionId + "|" + cwd)
    }

    private func send(_ mode: SendMode) {
        let typed = model.draft
        guard canSend else { return }
        // A Room post (a Member's zoom) goes to the Room, never to the Duck's chat.
        if let post = roomPost {
            post(typed.trimmingCharacters(in: .whitespacesAndNewlines))
            model.setDraft("")
            focusToken += 1
            return
        }
        // Images are saved into the chat's folder only now; if that fails nothing is sent and everything stays.
        guard let t = images.prepareToSend(text: typed, folder: session.cwd) else { return }
        let sentImages = images.hasImages
        let key = session.key
        // The mode only means something mid-turn; an idle chat is simply sent.
        let effective: SendMode = working ? mode : .queue
        if working { queueSteerExplained = true }
        // The field clears as it sends and keeps focus, so the next message can be typed at once.
        focusToken += 1
        if sentImages { images.clear() }
        Task { _ = await model.send(t, to: key, mode: effective) }
    }
}

/// The dock's progress tracker and its live row (working glyph, clock, Stop) with the next-attention pill: the only part of the
/// bottom bar that reads the steps and the resolved dock, so it alone re-runs on every event of a working chat.
private struct DockLiveSection: View {
    @Environment(\.chatView) private var chat
    @Environment(AppModel.self) private var model
    @Environment(\.zoomComposer) private var zoom
    let session: HostSession

    private var facts: ChatPageFacts { ChatPageFacts(model: model, session: session, chat: chat) }
    /// The zoom answers its own question with the card's pills, so its dock has no "Next request" jump while one is open.
    private var jumpsAway: Bool { !(zoom != nil && facts.nativeCard != nil) && WorkbenchNav.attention(model) != nil }
    private var activityCache: ActivityDerivedCache { model.chatCaches.caches(for: session.key).activity }

    /// The agent's progress tracker (Squeak's set_progress), newest update of the turn; gone once cleared.
    private var tracker: ProgressTracker? {
        guard facts.isNative, case .progress(let steps, let current, let percent, let status)? =
            activityCache.progressDetail(model.activity), !steps.isEmpty else { return nil }
        return ProgressTracker(steps: steps, current: current, percent: percent, status: status)
    }

    /// The live row, in the dock (§8.10): reserved while a turn runs, so nothing can clip it.
    private func liveRow(_ dock: ChatDock.Resolved) -> some View {
        WorkbenchLiveRow(
            steps: activityCache.listed(model.activity), since: activityCache.turnStart(messages: model.displayMessages, activity: model.activity),
            label: dock.line,
            onStop: facts.canStop ? { facts.stop() } : nil)
    }

    var body: some View {
        if let tracker { tracker }
        // One row, one pill: the live row (when a turn runs) at the left, the next-attention pill at the right.
        let dock = facts.dock
        let attentionRow = DockAttentionRow.layout(showsLiveRow: dock.showsRow, hasAttentionJump: jumpsAway)
        if attentionRow.showsRow {
            HStack(spacing: 10) {
                if attentionRow.showsLive { liveRow(dock) }
                Spacer(minLength: 8)
                if attentionRow.showsPill { NextAttentionPill() }
            }
            .frame(height: 40)
        }
    }
}

/// A Squeak chat's queued-message stack. It reads the timeline's turns (which move with every event), so it is its own view.
private struct NativeQueueSection: View {
    @Environment(AppModel.self) private var model
    let session: HostSession
    let transcriptHoldsQueue: Bool

    var body: some View {
        NativeQueueStack(session: session, transcriptHoldsQueue: transcriptHoldsQueue,
                         inTranscript: Set(model.timeline(for: session.key).turns.compactMap { $0.turnId == nil && $0.state == .queued ? $0.queuedId : nil }))
    }
}


/// The transcript's stack: lazy for a timeline chat (see the comment where it is used), plain for the rest.
private struct TranscriptStack<Content: View>: View {
    let lazy: Bool
    @ViewBuilder let content: () -> Content
    var body: some View {
        if lazy { LazyVStack(alignment: .leading, spacing: 0, content: content) } else { VStack(alignment: .leading, spacing: 0, content: content) }
    }
}

/// The transcript column, at most `TranscriptColumn.maxWidth` wide and never wider than the container, so the stack
/// is proposed a single width and its text is typeset once per width; the flexible cap only until the first reading.
private struct TranscriptColumnWidth: ViewModifier {
    let container: CGFloat
    let cap: CGFloat

    func body(content: Content) -> some View {
        // An upper bound only, never a minimum: a minimum from the measured width pins the ScrollView at its old size when
        // the centre narrows (a work pane opening), so the chat overflowed both sides instead of reflowing.
        content.frame(maxWidth: TranscriptColumn.maxWidth(container: container, cap: cap))
    }
}

/// Scrolls a chat to the turn a Room tap named (`ChatTurnJump`). It sits inside the transcript's scroll view and acts only on a
/// request for this chat; the request is cleared once taken, and a turn that is not loaded leaves the chat where it was.
private struct TurnJumpDriver: View {
    let chat: String
    let rows: [ChatTurnJump.Row]
    @Environment(AppModel.self) private var model

    var body: some View {
        ScrollViewReader { proxy in
            Color.clear
                .onChange(of: model.turnJump, initial: true) { _, request in
                    guard let request, request.chat == chat else { return }
                    model.turnJump = nil
                    guard let id = ChatTurnJump.rowId(turnId: request.turnId, among: rows) else { return }
                    // After the chat has laid out (it may have just opened).
                    Task { @MainActor in
                        try? await Task.sleep(for: .milliseconds(180))
                        withAnimation(Motion.standard) { proxy.scrollTo(id, anchor: .top) }
                    }
                }
        }
        .allowsHitTesting(false).accessibilityHidden(true)
    }
}

/// The question a Needs-you row opened this chat for, pinned above the composer (spec 27.12). Same anatomy as the cards that
/// need you (DESIGN.md §8.10): a 3pt `subtle` edge, the question in `ink`, a quiet label above it.
private struct PinnedQuestionStrip: View {
    let text: String

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack(spacing: 6) {
                Lucide(.pin, size: 12, color: Theme.muted)
                Text("Waiting on you").font(Typo.meta).foregroundStyle(Theme.muted)
            }
            Text(verbatim: text).font(Typo.body).foregroundStyle(Theme.ink)
                .lineLimit(4).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.leading, 14).padding(.trailing, 12).padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surfaceRaised, in: RoundedRectangle(cornerRadius: Radius.control))
        .overlay(alignment: .leading) { Rectangle().fill(Theme.subtle).frame(width: 3) }
        .clipShape(RoundedRectangle(cornerRadius: Radius.control))
        .overlay(RoundedRectangle(cornerRadius: Radius.control).strokeBorder(Theme.line))
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Waiting on you: \(text)")
    }
}

/// The body while the chat's first read is out (`ChatLoadState`): the chat's title over a quiet skeleton, never the empty state;
/// after a few seconds "Still loading…" with Retry, and a read that gave up in words.
private struct ChatLoadingBody: View {
    let session: HostSession
    let retry: () -> Void
    @Environment(AppModel.self) private var model
    @State private var since = Date()

    var body: some View {
        TimelineView(.periodic(from: .now, by: 1)) { context in
            let state = ChatLoadState.decide(phase: .loading, elapsed: context.date.timeIntervalSince(since), failure: nil)
            VStack(alignment: .leading, spacing: 10) {
                Text(verbatim: model.workbenchTitle(session)).font(Typo.title).foregroundStyle(Theme.ink).lineLimit(2)
                    .frame(maxWidth: 820, alignment: .leading).padding(.horizontal, 16).padding(.top, 14)
                switch state {
                case .failed(let words):
                    Text(verbatim: words).font(Typo.body).foregroundStyle(Theme.negative).padding(.horizontal, 16)
                    retryButton
                case .skeleton(let slow):
                    LoadingSkeleton(shape: .messages, word: slow ? "Still loading…" : "Opening chat…")
                    if slow { retryButton }
                case .content, .empty:
                    LoadingSkeleton(shape: .messages, word: "Opening chat…")
                }
            }
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .onChange(of: session.key) { since = Date() }
    }

    private var retryButton: some View {
        Button("Retry", action: retry).buttonStyle(SecondaryButtonStyle()).padding(.horizontal, 16)
    }
}
