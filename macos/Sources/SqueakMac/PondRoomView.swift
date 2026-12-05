import AppKit
import SqueakIcons
import SqueakMacCore
import SwiftUI

// The pond room (DESIGN.md §8.10, the centre): a group chat with the pond's ducks (people and ducks in one conversation,
// oldest to newest; the ducks working at the bottom; a composer that posts to the room or to one duck).

@MainActor @Observable
final class PondRoomModel {
    enum Phase: Equatable { case loading, ready, unavailable, failed, engineUpdating }

    let projectId: String
    /// A Member's view of someone else's pond: `projectId` is the pond's id and the host answers from what the Owner's Mac published.
    let member: Bool
    private(set) var feed = RoomFeed() { didSet { feedRevision &+= 1 } }
    /// Bumped on every change to `feed`: the stamp the folded rows (`items`) are kept by.
    private(set) var feedRevision = 0
    /// The feed folded into rows, once per change of its inputs rather than once per body pass.
    @ObservationIgnored let items = RoomItemsCache()
    /// Member's view: the sentence shown while the Owner's Mac is not running; nil while it is.
    private(set) var ownerOffline: String?
    /// Member's view: false when the Owner turned messaging off for this person.
    private(set) var canPost = true
    private(set) var phase: Phase = .loading
    private(set) var loadingOlder = false
    /// Who is here and typing (19.6). No source feeds it on the Mac yet, so it stays empty and nothing draws.
    private(set) var signals = RoomSignals.empty
    /// The last earlier-page read failed; cleared when it is tried again.
    private(set) var olderFailed = false
    var filter = RoomFilter()
    static let pageSize = 50

    /// Room v3: "While you were away" (nil until read, or from a host without the route), and its state for this visit.
    private(set) var away: AwayDigest?
    var awayState = AwayState()
    /// A request to scroll to a work card and flash it (the Away header, a Duck's avatar, the rail's Shelf); the Room answers it.
    struct CardJump: Equatable { var target: String; var flash: String?; var n: Int }
    private(set) var jumpRequest: CardJump?
    func requestJump(to cardId: String) { jumpRequest = CardJump(target: RoomWorkRow.id(cardId), flash: cardId, n: (jumpRequest?.n ?? 0) + 1) }
    /// Room v3 zoom (`RoomZoomLayer`): a card opened into its Duck's chat in a layer above the feed. The feed is never touched by it.
    var zoom = RoomZoom()
    /// The chat that was loaded under the Room when the zoom began (loaded again when it ends), and the pending end-of-animation step.
    @ObservationIgnored var zoomResume: SessionKey?
    @ObservationIgnored var zoomSettleTask: Task<Void, Never>?
    /// Where the feed stands, set by the feed as it draws (a closure, not observed: it is read only when a zoom begins).
    @ObservationIgnored var feedPosition: () -> RoomFeedPosition = { RoomFeedPosition(rowIds: [], anchorId: nil) }
    /// Scrolls to any row of the feed (no flash).
    func requestScroll(to rowId: String) { jumpRequest = CardJump(target: rowId, flash: nil, n: (jumpRequest?.n ?? 0) + 1) }

    var draft: String {
        didSet { ContainerDrafts.shared.set(draft, for: ContainerDrafts.room(projectId)) }
    }
    var reply: RoomReply?
    private(set) var replyFocusToken = 0
    /// 19.5: the one thread open in the side panel (its first post's id), what the host's thread read gave for threads read so far,
    /// the reply being typed per thread, and the last refusal of a reply or reaction.
    private(set) var openThreadId: String?
    private(set) var fetchedThreads: [String: [RoomPost]] = [:]
    var threadDrafts: [String: String] = [:]
    private(set) var threadSending = false
    private(set) var threadError: String?

    @ObservationIgnored private var running = false
    @ObservationIgnored private var warming = false
    @ObservationIgnored private var retryingLoad = false
    /// What the person is attaching to the next message; survives leaving the room and coming back.
    @ObservationIgnored let tray = RoomAttachmentTray()
    /// The attachments of a message still on its way, kept so Retry sends them again.
    @ObservationIgnored private var outgoing: [String: [OutgoingAttachment]] = [:]

    init(projectId: String, member: Bool = false) {
        self.projectId = projectId
        self.member = member
        self.draft = ContainerDrafts.shared.draft(for: ContainerDrafts.room(projectId))
    }

    /// When the Room was last read up to (ms), as it was when this visit began: the "3 new" divider sits before the first thing
    /// after it and stays put for the whole visit. Remembered per Pond on this Mac; nil when the Room was never opened here.
    private(set) var visitSeenAt: Int64?
    private var seenKey: String { RoomVisit.seenKey(projectId: projectId) }

    /// The newest thing in the Room when this visit's rows first drew: later arrivals were read as they came.
    private(set) var visitThrough: Int64?

    func beginVisit() {
        let stored = UserDefaults.standard.object(forKey: seenKey) as? Int64
        visitSeenAt = stored
        visitThrough = nil
        awayState = AwayState()
        beginReadVisit()
    }

    /// 19.7 (flag `roomPostThreads`, served by the host): the person's `readUpTo`, a Pond feed seq. `visitReadUpTo` is where it stood
    /// when this visit began: the "New" divider sits before the first message after it and stays put for the whole visit.
    private(set) var readServed = false
    private(set) var readUpTo: Int?
    private(set) var visitReadUpTo: Int?
    private(set) var visitThroughSeq: Int?
    @ObservationIgnored private var pendingRead: Task<Void, Never>?
    @ObservationIgnored private var pendingSeq: Int?

    /// A visit starts when the Room first draws and each time the page is shown again.
    func beginReadVisit() {
        visitReadUpTo = readUpTo
        visitThroughSeq = nil
    }

    /// Reads the person's marker from the host; nothing changes where the host does not serve it (a Member, flag off).
    func loadReadState(host: NativeHostClient) async { await loadReadState(client: client(host)) }

    private func loadReadState(client: RoomClient) async {
        guard !member, let state = try? await client.readState(project: projectId) else { return }
        readServed = true
        if let held = state.readUpTo { readUpTo = max(readUpTo ?? held, held) }
        if visitThroughSeq == nil { visitReadUpTo = readUpTo }
    }

    /// The person reached the newest end with the window visible and the Room shown: write `readUpTo` after a short wait, never lower.
    func advanceRead(visible: Bool, shown: Bool, atBottom: Bool, host: NativeHostClient) {
        guard readServed, feed.latestSeq > 0,
              let seq = RoomReadRules.advance(current: pendingSeq ?? readUpTo, newest: feed.latestSeq, visible: visible, roomShown: shown, atBottom: atBottom) else { return }
        pendingSeq = seq
        pendingRead?.cancel()
        pendingRead = Task { [weak self] in
            try? await Task.sleep(for: RoomReadRules.debounce)
            guard !Task.isCancelled else { return }
            await self?.writeRead(host: host)
        }
    }

    /// Leaving the Room (or its page): writes what is waiting now.
    func flushRead(host: NativeHostClient) async {
        pendingRead?.cancel()
        await writeRead(host: host)
    }

    private func writeRead(host: NativeHostClient) async {
        guard let seq = pendingSeq else { return }
        pendingSeq = nil
        do {
            try await client(host).markRead(project: projectId, upTo: seq)
            readUpTo = max(readUpTo ?? 0, seq)
            RoomUnreadStore.shared.noteRead(projectId: projectId, upTo: seq)
        } catch {
            pendingSeq = pendingSeq ?? seq
        }
    }

    func noteVisitEdge(_ items: [RoomItem]) {
        if visitThrough == nil { visitThrough = RoomUnread.seenUpTo(items) }
        if visitThroughSeq == nil { visitThroughSeq = feed.latestSeq }
    }

    /// The Room has been read up to its newest thing (written while it is on screen at its newest end, and as it is left).
    func markSeen(_ items: [RoomItem]) {
        guard let t = RoomVisit.markToWrite(newest: RoomUnread.seenUpTo(items), stored: UserDefaults.standard.object(forKey: seenKey) as? Int64) else { return }
        UserDefaults.standard.set(t, forKey: seenKey)
    }

    func beginReply(_ reply: RoomReply) {
        draft = reply.insertingMention(in: draft, replacing: self.reply)
        self.reply = reply
        replyFocusToken += 1
    }

    /// A profile's Message: the caret goes back to the composer, sending to the whole room as before.
    func focusComposer() { replyFocusToken += 1 }

    /// A profile's Mention: "@Name " goes into the draft (once) and the composer takes focus.
    func mention(_ name: String) {
        draft = RoomProfile.insertingMention(of: name, into: draft)
        replyFocusToken += 1
    }

    private func client(_ host: NativeHostClient) -> RoomClient { RoomClient(host: host, member: member) }

    /// What a Member sees when the Owner's Mac does not name itself (a stream frame without a sentence).
    static let ownerAwayLine = RoomOwnerLine.away

    /// Reads the room, then follows its stream until the task is cancelled.
    func run(host: NativeHostClient) async {
        guard !running else { return }
        running = true
        defer { running = false }
        let client = client(host)
        await initialRead(client)
        await loadAway(client)
        guard phase == .ready || phase == .failed || phase == .engineUpdating else { return }
        for await event in client.events(project: projectId) {
            switch event {
            case .hello(let latest): await react(feed.hello(latestSeq: latest), client)
            case .post(let p):
                var f = feed
                let effect = f.receive(p)
                feed = f
                refreshFetched(p)
                await react(effect, client)
            case .turn(let t): feed.upsert(turn: t)
            case .task(let j): feed.upsert(job: j)
            case .thread(let t): feed.upsert(thread: t)
            case .owner(let line): ownerOffline = RoomOwnerLine.streamed(line)
            case .reconnected: await catchUp(client)
            }
        }
    }

    private func initialRead(_ client: RoomClient) async {
        do {
            guard let page = try await client.page(project: projectId, limit: Self.pageSize) else { phase = .unavailable; return }
            var f = feed
            f.apply(page: page, pageSize: Self.pageSize)
            feed = f
            if member { ownerOffline = page.ownerOffline; canPost = page.canPost }
            await loadReadState(client: client)
            phase = .ready
        } catch {
            phase = await EngineUpdateState.calmLine(after: error) == nil ? .failed : .engineUpdating
            try? await Task.sleep(for: .seconds(3))
            // A Try again may have read the Room while this waited.
            if feed.loaded { phase = .ready; return }
            if !Task.isCancelled { await initialRead(client) }
        }
    }

    /// What happened since the person last read (Room v3); nothing changes where the host does not serve it.
    func loadAway(host: NativeHostClient) async { await loadAway(client(host)) }

    private func loadAway(_ client: RoomClient) async {
        guard let digest = try? await client.away(project: projectId) else { return }
        away = digest
    }

    private func react(_ effect: RoomFeedEffect, _ client: RoomClient) async {
        if case .refetch = effect { await catchUp(client) }
    }

    private func catchUp(_ client: RoomClient) async {
        guard feed.loaded else { await initialRead(client); return }
        guard let page = try? await client.page(project: projectId, since: feed.latestSeq) else { return }
        var f = feed
        f.apply(page: page)
        feed = f
        if member { ownerOffline = page.ownerOffline; canPost = page.canPost }
    }

    /// Reads (or catches up) the room without following its stream, for the rail's Tasks list on a page that is not the Room.
    /// Does nothing while the Room page itself is following, which keeps the same feed current.
    func warm(host: NativeHostClient) async {
        guard !running, !warming else { return }
        warming = true
        defer { warming = false }
        let client = client(host)
        if feed.loaded { await catchUp(client); return }
        guard let page = try? await client.page(project: projectId, limit: Self.pageSize) else { return }
        guard !running, !feed.loaded else { return }
        var f = feed
        f.apply(page: page, pageSize: Self.pageSize)
        feed = f
        if member { ownerOffline = page.ownerOffline; canPost = page.canPost }
        phase = .ready
    }

    /// Try again on a Room that failed to load: shows the skeleton and reads once now instead of waiting for the next
    /// automatic attempt. A failure goes back to the failed state, which keeps retrying on its own.
    func retryLoad(host: NativeHostClient) async {
        guard phase == .failed || phase == .engineUpdating, !retryingLoad, !feed.loaded else { return }
        retryingLoad = true
        defer { retryingLoad = false }
        let previous = phase
        phase = .loading
        do {
            guard let page = try await client(host).page(project: projectId, limit: Self.pageSize) else { phase = .unavailable; return }
            guard !feed.loaded else { phase = .ready; return }
            var f = feed
            f.apply(page: page, pageSize: Self.pageSize)
            feed = f
            if member { ownerOffline = page.ownerOffline; canPost = page.canPost }
            phase = .ready
        } catch {
            phase = previous
        }
    }

    func loadOlder(host: NativeHostClient) async {
        guard feed.hasMoreBefore, !loadingOlder, let before = feed.oldestSeq else { return }
        loadingOlder = true
        olderFailed = false
        defer { loadingOlder = false }
        guard let page = try? await client(host).page(project: projectId, before: before, limit: Self.pageSize) else { olderFailed = true; return }
        var f = feed
        f.prepend(page: page, pageSize: Self.pageSize)
        feed = f
    }

    // MARK: Threads and reactions (19.5)

    /// A post that came again (a reaction, a new reply): a thread read earlier takes the new copy, or the new reply.
    private func refreshFetched(_ p: RoomPost) {
        let root = p.threadOf ?? p.id
        guard var list = fetchedThreads[root] else { return }
        if let i = list.firstIndex(where: { $0.id == p.id }) { list[i] = p } else if p.threadOf != nil { list.append(p) }
        fetchedThreads[root] = list
    }

    /// Opens a thread in the panel (replacing the one open) and reads it from the host; what is held shows meanwhile.
    func openThread(_ id: String, host: NativeHostClient) async {
        openThreadId = RoomThreads.opening(id, current: openThreadId)
        threadError = nil
        guard !member, let posts = try? await client(host).thread(project: projectId, id: id), openThreadId == id else { return }
        fetchedThreads[id] = posts
    }

    func closeThread() { openThreadId = RoomThreads.closing(current: openThreadId); threadError = nil }

    /// Your reaction to a post, toggled by the host; the post it answers replaces the row. A Member's has no route yet.
    func react(postId: String, emoji: String, host: NativeHostClient) async {
        guard !member else { return }
        do {
            let post = try await client(host).react(project: projectId, postId: postId, emoji: emoji)
            var f = feed
            _ = f.receive(post)
            feed = f
            refreshFetched(post)
        } catch { threadError = RoomTasks.refusal(error) }
    }

    /// A reply typed in a thread (`RoomThreads.replyRoute` says where it goes); the draft goes when the host took it.
    func sendReply(root: String, text: String, host: NativeHostClient) async {
        let clean = RoomPostRules.clean(text)
        let route = RoomThreads.replyRoute(rootIsCard: isCard(root), member: member)
        guard route != .none, !threadSending, RoomPostRules.accepts(text: text, attachmentCount: 0, member: member) else { return }
        threadSending = true; threadError = nil
        defer { threadSending = false }
        switch route {
        case .comment:
            await comment(cardId: root, text: clean, host: host)
        case .threadReply:
            do {
                let post = try await client(host).reply(project: projectId, inThread: root, text: clean)
                var f = feed
                _ = f.receive(post)
                feed = f
                refreshFetched(post)
            } catch { threadError = RoomTasks.refusal(error); return }
        case .none: return
        }
        threadDrafts[root] = nil
    }

    /// A Task's card, or a plan card: replies to it go through the comment path.
    func isCard(_ postId: String) -> Bool {
        feed.jobs.contains { $0.messageId == postId } || feed.rows.contains { $0.post.id == postId && $0.post.kind == .plan }
    }

    /// A message to the whole room (or to a person, whose name leads it).
    func send(_ text: String, attachments: [OutgoingAttachment] = [], host: NativeHostClient) async {
        let clean = RoomPostRules.clean(text)
        guard RoomPostRules.accepts(text: text, attachmentCount: attachments.count, member: member) else { return }
        let level: RoomLevel = .room
        let id = feed.addPending(
            text: clean, level: level, author: RoomAuthor(kind: .person, name: "You"), at: Int64(Date().timeIntervalSince1970 * 1000),
            attachments: attachments.map(\.placeholder))
        if !attachments.isEmpty { outgoing[id] = attachments }
        await deliver(pendingId: id, text: clean, level: level, host: host)
    }

    func retry(_ id: String, host: NativeHostClient) async {
        guard let row = feed.pendingRow(id), row.failed else { return }
        // The send below carries the first attempt's key (`NativeHostClient.keyed`), so a copy that did arrive is not posted twice.
        feed.retry(pendingId: id)
        await deliver(pendingId: id, text: row.post.text, level: row.post.level, host: host)
    }

    /// "Make task" on a person's message; a refusal shows inline under it.
    func makeJob(messageId: String, host: NativeHostClient) async {
        let key = "msg:" + messageId
        feed.clearJobLocal(key)
        if member {
            // Queued for the Owner's Mac: the Task shows when it has made it (waiting for approval unless this Member may start).
            do {
                let queued = try await client(host).queueTask(pond: projectId, messageId: messageId)
                feed.queueJob(key)
                if queued.offline { ownerOffline = RoomOwnerLine.queued(queued.line) }
            } catch { feed.failJob(key, message: RoomTasks.refusal(error)) }
            return
        }
        do { feed.upsert(job: try await RoomClient(host: host).makeJob(project: projectId, messageId: messageId)) }
        catch { feed.failJob(key, message: RoomTasks.refusal(error)) }
    }

    /// A comment on a duck's plan card: the host delivers it to that duck at its next turn; it also shows in the Room.
    func comment(cardId: String, text: String, host: NativeHostClient) async {
        if member {
            // Queued for the Owner's Mac like any Member message; the reply shows when it has applied it.
            if let queued = try? await client(host).queue(pond: projectId, text: text, replyTo: cardId), queued.offline {
                ownerOffline = RoomOwnerLine.queued(queued.line)
            }
            return
        }
        if let post = try? await RoomClient(host: host).comment(project: projectId, on: cardId, text: text) {
            _ = feed.receive(post)
        }
    }

    /// Go, Not now, Start a new duck, Allow, No: shown at once, reconciled by the job the host answers with.
    func act(jobId: String, _ action: RoomTaskAction, title: String? = nil, host: NativeHostClient) async {
        let place = feed.placeToSend(jobId: jobId, action: action)
        let include = feed.includeToSend(taskId: jobId, action: action)
        feed.beginJob(jobId, action: action, title: title)
        await perform(jobId, action, place: place, include: include, host: host)
    }

    /// A Room message in or out of a Task's discussion: nothing is sent until Go, Allow or Start.
    func setIncluded(taskId: String, messageId: String, _ included: Bool) { feed.setIncluded(messageId, included, task: taskId) }

    /// "Change" on a Task's place: nothing is sent until Go, Allow or Start.
    func choosePlace(jobId: String, _ place: RoomTaskPlace) { feed.setJobPlace(jobId, place) }

    private func perform(_ id: String, _ action: RoomTaskAction, place: RoomTaskPlace?, include: [String]? = nil, host: NativeHostClient) async {
        do {
            switch try await client(host).decide(project: projectId, jobId: id, action: action, place: place, include: include) {
            case .task(let job):
                feed.upsert(job: job)
                // The host took it. A card whose version did not change ignores the answer, so the press ends here too.
                feed.clearJobLocal(id)
            case .queued(let queued):
                // A Member's decision waits for the Owner's Mac: the button stays pressed until the card's next version arrives.
                if queued.offline { ownerOffline = RoomOwnerLine.queued(queued.line) }
                feed.sentToOwner(id, at: Date())
                Task { [weak self] in
                    try? await Task.sleep(for: .seconds(WorkCardPresentation.memberPressWait))
                    self?.feed.expireMemberPress(id, now: Date())
                }
            }
        }
        catch { feed.failJob(id, message: RoomTasks.refusal(error)) }
    }

    // MARK: Ducks

    /// Rename a duck or set its role (`PATCH .../duck`); the host's answer is what shows. Returns a refusal sentence.
    @discardableResult
    func edit(sessionId: String, name: RoomDuckField = .unchanged, role: RoomDuckField = .unchanged, host: NativeHostClient) async -> String? {
        do {
            let r = try await RoomClient(host: host).patchDuck(sessionId: sessionId, name: name, role: role)
            if var t = feed.threads.first(where: { $0.sessionId == sessionId }) {
                if name != .unchanged { t.name = r.name }
                if role != .unchanged { t.role = r.role }
                feed.upsert(thread: t)
            }
            return nil
        } catch { return RoomTasks.refusal(error) }
    }

    /// Put a duck open or closed (`NativeHostClient.setDuckOpen`): shown at once, put back if the host refuses.
    func setOpen(sessionId: String, duckId: String, open: Bool, host: NativeHostClient) async {
        let before = feed.threads.first { $0.sessionId == sessionId }
        if var t = before, t.isOpen != open { t.isOpen = open; feed.upsert(thread: t) }
        do { try await RoomClient(host: host).setOpen(duckId: duckId, open: open) }
        catch { if let before { feed.upsert(thread: before) } }
    }

    private func deliver(pendingId: String, text: String, level: RoomLevel, host: NativeHostClient) async {
        if member {
            // Queued for the Owner's Mac: the row stays pending until its post comes back through the stream (the feed matches it
            // by text), so a message sent while that Mac is away keeps reading as waiting.
            do {
                let queued = try await client(host).queue(pond: projectId, text: text)
                if queued.offline { ownerOffline = RoomOwnerLine.queued(queued.line) }
            } catch { feed.markFailed(pendingId: pendingId) }
            return
        }
        do {
            let post = try await client(host).send(project: projectId, text: text, level: level, attachments: outgoing[pendingId] ?? [])
            outgoing[pendingId] = nil
            feed.reconcile(pendingId: pendingId, with: post)
        } catch {
            feed.markFailed(pendingId: pendingId)
        }
    }
}

/// One model per project, so leaving the room and coming back keeps what was read. A feature model injected by environment
/// at every window root (05.18); `.shared` is for the roots that inject it and for non-view callers (the rail warmer, the
/// pond workspace, snapshots).
@MainActor @Observable
final class PondRoomStore {
    static let shared = PondRoomStore()
    @ObservationIgnored private var registry = KeyedRegistry<PondRoomModel>()
    func model(for projectId: String, member: Bool = false) -> PondRoomModel {
        registry.value(for: projectId) { PondRoomModel(projectId: projectId, member: member) }
    }
}

// MARK: - View

/// Reports when the Room becomes the shown page of its Pond, or stops being it. It is the only reader of the page that draws, so
/// a Dashboard/Room switch re-runs this empty body and not `PondRoomView.body` (which folds the whole feed into rows).
struct RoomShownProbe: View {
    let key: String?
    let changed: (Bool) -> Void

    var body: some View {
        let shown = key.map { Navigator.shared.page(of: $0) == .room } ?? true
        Color.clear.frame(width: 0, height: 0).allowsHitTesting(false).onChange(of: shown) { _, now in changed(now) }
    }
}

/// The pond's room (draft A): header, one conversation, the ducks working, composer. The right zone holds the roster
/// (`RoomRightColumn`).
struct PondRoomView: View {
    @Environment(PondsModel.self) private var pondsModel
    @Environment(PondRoomStore.self) private var roomStore
    let projectId: String
    /// A Member's view of the Owner's Room (the id is the pond's): read and post, nothing else.
    var member = false
    /// The pond's directory key.
    var key: String?
    /// Room for the sidebar toggle when the sidebar is closed.
    var leadingInset: CGFloat = 0
    /// False when the pond's one shared header is drawn above both pages (new layout): the page is then content only.
    var showsHeader = true

    @Environment(AppModel.self) private var model
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var atBottom = true
    @State private var unseen = 0
    @State private var ledger = RoomFadeLedger()
    @State private var openNote: String?
    @Environment(\.workbenchVisible) private var workbenchVisible
    /// 19.7: the "New" divider has been scrolled to once for this visit.
    @State private var scrolledToNew = false
    @State private var search = RoomSearchModel()
    /// The work card being pointed at: its row flashes for a moment.
    @State private var flashCard: String?
    /// The pane is narrow (side inset 20, not 24); read from the pane's width, flips only at the threshold.
    @State private var compact = false
    /// The pane's width in whole points: the one column shrinks with it (`ContentColumn`).
    @State private var paneWidth: CGFloat = 0
    /// Room v3 zoom: the namespace the cards' frames and the zoom layer share.
    @Namespace private var zoomNamespace

    private var room: PondRoomModel { roomStore.model(for: projectId, member: member) }

    /// The Owner's first name for a Member's view; nil for the Owner's own Room.
    private var ownerName: String? { member ? key.flatMap { pondsModel.chrome(key: $0).ownerName } : nil }

    /// Why a Member cannot post (the Owner turned messaging off, or the role only watches); nil when they can.
    private var postBlock: String? {
        guard member else { return nil }
        if case .disabled(let reason) = key.map({ pondsModel.chrome(key: $0).composer }) ?? .full { return reason }
        return room.canPost ? nil : RoomCopy.messagingOff(ownerName: ownerName)
    }

    var body: some View {
        let room = room
        let streams = RoomPlaces.streams(model.git.workspaces, projectId: projectId)
        let taken = model.git.workspaces.filter { $0.projectId == projectId }.map(\.branch)
            + (model.native.projects.first { $0.id == projectId }.map { [$0.defaultBranch] } ?? [])
        VStack(spacing: 0) {
            if showsHeader, let key { RoomHeader(key: key, ducks: RoomDucks.headerDucks(roster: RoomRosterStore.shared.model(for: projectId).list, threads: room.feed.threads), open: openThread, leadingInset: leadingInset) }
            content(room)
        }
        .overlay(alignment: .top) {
            if let openNote {
                Text(verbatim: openNote).font(.system(size: 12)).foregroundStyle(Theme.ink)
                    .padding(.horizontal, 12).padding(.vertical, 6).background(Theme.surface, in: Capsule())
                    .padding(.top, Metrics.header + 8).transition(.opacity).accessibilityAddTraits(.isStaticText)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .environment(\.roomSideInset, CGFloat(compact ? RoomChannel.narrowInset : RoomChannel.wideInset))
        .environment(\.roomPaneWidth, paneWidth)
        .environment(\.roomZoomNamespace, zoomNamespace)
        // Leaving the Room for anything but a page of the Pond drops the zoom (the chat it loaded is the new page's, or put back).
        .onChange(of: model.location) { _, loc in if room.zoom.isActive, !loc.isPondRoute { room.dismissZoom(app: model) } }
        .background(GeometryReader { g in
            Color.clear.onAppear { compact = g.size.width < CGFloat(RoomChannel.narrowBelow); paneWidth = g.size.width.rounded(.down) }
                .onChange(of: g.size.width.rounded(.down)) { _, w in paneWidth = w }
                .onChange(of: g.size.width < CGFloat(RoomChannel.narrowBelow)) { _, now in compact = now }
        })
        // No ground of its own: the centre column's one ground (`pondWashGround`) shows through, so the wash fades on under the bar.
        // Files dropped anywhere in the room are attached to the next message.
        .dropDestination(for: URL.self) { urls, _ in room.tray.add(urls); return !urls.isEmpty }
        .task(id: projectId) { await room.run(host: model.nativeHost) }
        .onAppear { room.beginVisit() }
        .environment(\.roomPlaceContext, RoomPlaceContext(streams: streams, taken: taken, choose: { id, p in room.choosePlace(jobId: id, p) }, include: { id, m, on in room.setIncluded(taskId: id, messageId: m, on) }))
    }

    @ViewBuilder private func content(_ room: PondRoomModel) -> some View {
        switch room.phase {
        case .unavailable:
            Text(verbatim: RoomCopy.unavailable(member: member, ownerName: ownerName)).font(.system(size: 14)).foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .engineUpdating:
            Text(verbatim: EngineUpdateState.line).font(.system(size: 14)).foregroundStyle(Theme.muted)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
        case .loading:
            VStack(spacing: 0) {
                RoomSkeletonView(reduceMotion: reduceMotion)
                RoomLoadingComposer(name: channelName)
            }
        case .failed:
            RoomLoadFailedView(retry: { Task { await room.retryLoad(host: model.nativeHost) } })
        case .ready:
            let selfId = member ? key.flatMap { pondsModel.detail(key: $0)?.me.id } : nil
            let stamp = RoomItemsCache.Stamp(
                feedRevision: room.feedRevision, owner: pondsModel.myName, memberView: member, selfId: selfId, canMakeMemberTask: room.canPost,
                mentionNames: [pondsModel.myName].compactMap { $0 }, bucket: TimeBucket.of(Date(), seconds: 60))
            let built = room.items.items(stamp, feed: room.feed, filesFor: { model.changesStore(for: $0).changes?.files.count })
            // 19.7: with the host's `readUpTo` the divider and count come from it; without, the 18.4 time-based divider as before.
            let unfolded = room.readServed
                ? RoomReadRules.insertDivider(into: built, readUpTo: room.visitReadUpTo, through: room.visitThroughSeq)
                : RoomUnread.insert(into: built, seenAt: room.visitSeenAt, through: room.visitThrough)
            let items = RoomWorkFold.apply(to: unfolded, seenAt: room.visitSeenAt)
            let working = RoomMessages.working(feed: room.feed)
            let mainColumn = VStack(spacing: 0) {
                conversation(room, items, working)
                if let key, !member { GitHubLineView(key: key, room: room) }
                if let line = room.ownerOffline {
                    // Said once, quietly, above the composer: nothing is lost, the Owner's Mac will pick it up.
                    column { Text(verbatim: line).font(.system(size: 12)).foregroundStyle(Theme.muted).frame(maxWidth: .infinity, alignment: .leading) }
                        .padding(.top, Space.s).accessibilityAddTraits(.isStaticText).accessibilityLabel(line)
                }
                column {
                    if let block = postBlock {
                        Text(verbatim: block).font(.system(size: 13)).foregroundStyle(Theme.muted).frame(maxWidth: .infinity, alignment: .leading)
                            .padding(14).background(Theme.surface, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    } else {
                        RoomTypingLine(names: RoomPresence.others(key.flatMap { pondsModel.detail(key: $0)?.members } ?? [], in: room.signals.typing).map(\.name))
                        RoomComposer(room: room, pondName: channelName, send: sendTo)
                        RoomComposerHint(duckNames: RoomChannel.hintDuckNames(room.feed.threads))
                    }
                }
                .padding(.bottom, 14).padding(.top, 10)
            }
            threaded(room, main: mainColumn)
                .overlay { zoomLayer(room, items) }
        }
    }

    /// The zoom: the zoomed card's Duck chat, a layer above the feed (never inside it), the same frame as the column.
    @ViewBuilder private func zoomLayer(_ room: PondRoomModel, _ items: [RoomItem]) -> some View {
        if room.zoom.showsLayer, room.zoom.sessionKey != nil {
            RoomZoomLayer(
                room: room, namespace: zoomNamespace, card: room.zoom.cardId.flatMap { RoomWorkFold.card($0, in: items) }, openAsTab: { openZoomAsTab(room, items) })
                .transition(.identity)
        }
    }

    /// 19.5: the Room, and beside it (or over its right edge in a narrow window) the open thread. The panel is the page's own, so the
    /// roster column outside it is never touched; `RoomThreads.placement` decides how the two share the width.
    @ViewBuilder private func threaded<Main: View>(_ room: PondRoomModel, main: Main) -> some View {
        if room.feed.threadsOn, let root = room.openThreadId {
            GeometryReader { geo in
                let place = RoomThreads.placement(roomWidth: Double(geo.size.width))
                let panel = RoomThreadPanel(room: room, root: root, key: key, member: member, openTarget: openTarget, open: openThread).id(root)
                switch place {
                case .beside(let width):
                    HStack(spacing: 0) {
                        main.frame(maxWidth: .infinity)
                        Rectangle().fill(Theme.line).frame(width: 1)
                        panel.frame(width: CGFloat(width))
                    }
                case .over(let width):
                    ZStack(alignment: .trailing) {
                        main
                        HStack(spacing: 0) {
                            Rectangle().fill(Theme.line).frame(width: 1)
                            panel.frame(width: CGFloat(width))
                        }
                        .shadow(color: .black.opacity(0.18), radius: 6)
                    }
                }
            }
        } else {
            main
        }
    }

    /// What the rows need to draw replies and reactions (all off while the host does not serve them).
    private func threadContext(_ room: PondRoomModel) -> RoomThreadContext {
        let me = member ? (key.flatMap { pondsModel.detail(key: $0)?.me.id } ?? "") : "owner"
        let members = key.flatMap { pondsModel.detail(key: $0)?.members } ?? []
        let people = Dictionary(members.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        let posts = room.feed.rows.map(\.post)
        let ducks = room.feed.threads
        return RoomThreadContext(
            enabled: room.feed.threadsOn, me: me, canReact: !member && room.feed.threadsOn,
            name: { RoomThreads.actorName($0, me: me, ducks: ducks, people: people) },
            summary: { id, hostCount in
                RoomThreads.summary(replies: RoomThreads.replies(to: id, in: posts), hostCount: hostCount, name: { RoomThreads.authorName($0, me: me, ducks: ducks) })
            },
            lastReply: { RoomChannel.lastReplyAt(to: $0, in: posts) },
            open: { id in Task { await room.openThread(id, host: model.nativeHost) } },
            react: { id, e in Task { await room.react(postId: id, emoji: e, host: model.nativeHost) } })
    }

    /// The pond's name as the channel's name.
    private var channelName: String { key.map { pondsModel.name(key: $0) } ?? "room" }

    /// The composer, its hint and the notes above it: the chat's content width, centred, inset by the channel's side inset.
    private func column<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        c().roomColumn(padded: true)
    }

    private func conversation(_ room: PondRoomModel, _ items: [RoomItem], _ working: [RoomWorkingLine]) -> some View {
        let messageCount = items.reduce(0) { n, i in if case .group(let g) = i { n + g.messages.count } else { n } }
        let count = items.count + working.count + messageCount
        let reply: ((RoomReply) -> Void)?
        if postBlock == nil {
            reply = { excerpt in room.beginReply(excerpt) }
        } else {
            reply = nil
        }
        let found = search.isOpen ? RoomSearch.matches(in: items, query: search.query) : []
        let atBottomNow = atBottom
        room.feedPosition = { RoomFeedPosition(rowIds: items.map(\.id), anchorId: atBottomNow ? items.last?.id : nil) }
        let viewState = RoomStates.decide(load: .ready, hasContent: !(items.isEmpty && working.isEmpty), olderLoading: room.loadingOlder, olderFailed: room.olderFailed)
        return ScrollViewReader { proxy in
            ScrollView {
                // Eager, not lazy: every row of the newest window is laid out at once, so the bottom anchor is exact from the
                // first layout and the slide's picture of the Room shows real rows while the page is off screen.
                VStack(alignment: .leading, spacing: 0) {
                    switch viewState {
                    case .empty: RoomEmptyView(name: channelName)
                    case .olderLoading: RoomOlderLoadingRow(reduceMotion: reduceMotion)
                    case .olderFailed: RoomOlderFailedRow(retry: { Task { await room.loadOlder(host: model.nativeHost) } })
                    default: EmptyView()
                    }
                    if room.awayState.shows(room.away), let digest = room.away {
                        RoomAwayHeader(
                            digest: digest, state: Binding(get: { room.awayState }, set: { room.awayState = $0 }),
                            jump: { item in awayJump(item, items: items, room: room) }, openChat: openThread)
                            .id("room-away")
                    }
                    ForEach(items) { item in
                        RoomItemView(
                            item: item, ducks: room.feed.threads, ledger: ledger, open: openThread, openTarget: openTarget, answer: answer,
                            retry: { id in Task { await room.retry(id, host: model.nativeHost) } },
                            makeJob: { id in Task { await room.makeJob(messageId: id, host: model.nativeHost) } },
                            reply: reply,
                            act: { jobId, a, title in Task { await room.act(jobId: jobId, a, title: title, host: model.nativeHost) } },
                            comment: { card, text in Task { await room.comment(cardId: card, text: text, host: model.nativeHost) } })
                            .roomSearchMark(item.id)
                    }
                    if !working.isEmpty {
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(working) { RoomWorkingRow(line: $0, open: openThread) }
                        }
                        .padding(.top, 14)
                    }
                    Color.clear.frame(height: 1).id("room-bottom")
                        .onAppear { atBottom = true; unseen = 0 }
                        .onDisappear { atBottom = false }
                }
                .environment(\.roomMemberView, member)
                .environment(\.roomWork, RoomWorkContext(
                    act: { id, a in Task { await room.act(jobId: id, a, host: model.nativeHost) } },
                    openChat: openThread, flash: flashCard,
                    zoom: { card in zoomCard(card, room) },
                    zoomPresence: { room.zoom.presence(of: $0) },
                    openArtifact: { openArtifact($0, room) }))
                .environment(\.roomSearchMarks, RoomSearchMarks(found: Set(found.map(\.target)), active: search.activeId))
                .environment(\.roomThreadContext, threadContext(room))
                .environment(\.roomProfileActions, RoomProfileActions(message: { room.focusComposer() }, mention: { room.mention($0) }))
                .environment(\.roomDuckClick, { target in duckClick(target, room) })
                .environment(\.roomSend, RoomSendContext(member: member, ownerReachable: room.ownerOffline == nil, ownerName: ownerName))
                .environment(\.roomPondId, key.flatMap { pondsModel.pond(key: $0)?.id })
                .environment(\.roomOpenCanvas, { card in
                    if let key { model.openCanvas(pond: key, path: card.openPath(memberView: member)) }
                })
                .padding(.vertical, Space.m)
                .roomColumn()
                .background(ScrollMemory(
                    id: "pond:\(key ?? projectId):room", fromBottom: true,
                    onNearTop: RoomStates.autoLoadsOlder(hasMoreBefore: room.feed.hasMoreBefore, olderFailed: room.olderFailed) ? { Task { await room.loadOlder(host: model.nativeHost) } } : nil))
            }

            .defaultScrollAnchor(.bottom)
            .overlay(alignment: .top) { if search.isOpen { RoomSearchBar(search: search, matches: found) } }
            // ⌘F opens the search bar (or puts the caret back in it); it never touches the composer's own keys.
            .background { Button("") { search.open() }.keyboardShortcut("f", modifiers: .command).frame(width: 0, height: 0).opacity(0).accessibilityHidden(true) }
            .onChange(of: room.jumpRequest) { _, req in
                guard let req else { return }
                jumpToCard(req, proxy: proxy)
            }
            .onChange(of: search.activeId) { _, id in
                guard let id else { return }
                withAnimation(reduceMotion ? nil : Motion.standard) { proxy.scrollTo(id, anchor: .center) }
            }
            .scrollIndicators(.hidden)   // no scroll bar riding along in the Dashboard/Room slide
            .onAppear { ledger.freeze(items.map(\.id)); room.noteVisitEdge(items); readTick(room, proxy, items) }
            .onDisappear {
                room.dismissZoom(app: model)
                room.markSeen(items)
                RoomUnreadStore.shared.setReading(projectId, false)
                Task { await room.flushRead(host: model.nativeHost) }
            }
            // 19.7: reading to the newest end advances `readUpTo`; a page switch or a hidden window stops it and writes what waits.
            .onChange(of: RoomReadTick(atBottom: atBottom, reading: workbenchVisible && model.windowVisible, latest: room.feed.latestSeq, unread: hasDivider(items))) { _, _ in readTick(room, proxy, items) }
            // The page is read by this probe's own body, never by the Room's: a Dashboard/Room switch must not re-fold the whole feed.
            .background(RoomShownProbe(key: key) { now in
                if !now { room.dismissZoom(app: model) }
                readTick(room, proxy, items)
                guard now else { return }
                Task { await room.loadAway(host: model.nativeHost) }
                scrolledToNew = false
                if room.readServed { room.beginReadVisit(); Task { await room.loadReadState(host: model.nativeHost); readTick(room, proxy, items) } }
            })
            .onChange(of: count) { old, new in
                if atBottom { room.markSeen(items) }
                guard new > old else { return }
                if atBottom { proxy.scrollTo("room-bottom", anchor: .bottom) } 
            }
            .onChange(of: messageCount) { old, new in if !atBottom { unseen += RoomJump.arrived(old: old, new: new) } }
            .overlay(alignment: .bottom) {
                if let plan = RoomJump.plan(atBottom: atBottom, unseen: unseen) {
                    Button {
                        unseen = 0
                        withAnimation(reduceMotion ? nil : Motion.standard) { proxy.scrollTo("room-bottom", anchor: .bottom) }
                    } label: {
                        HStack(spacing: 6) {
                            Lucide(.arrowUp, size: 14, color: Theme.ink).rotationEffect(.degrees(180))
                            Text(verbatim: plan.label).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.ink)
                        }
                        .padding(.horizontal, 12).frame(height: Metrics.pill + 4)
                        .background(Theme.surfaceRaised, in: Capsule()).overlay(Capsule().strokeBorder(Theme.lineStrong))
                    }
                    .buttonStyle(.squeakPlain).padding(.bottom, Space.s).transition(.opacity)
                    .accessibilityLabel(plan.count > 0 ? plan.label : "Scroll to the latest message")
                }
            }
            .animation(reduceMotion ? nil : Motion.quick, value: atBottom)
        }
    }

    // MARK: Unread (19.7)

    /// The Room is the shown page of its Pond. Read live (in actions), never from `body`: see `RoomShownProbe`.
    private var shown: Bool { key.map { Navigator.shared.page(of: $0) == .room } ?? true }
    /// The person can see the Room right now: window visible, nothing laid over it, the Room the shown page.
    private var reading: Bool { workbenchVisible && model.windowVisible && shown }

    private func hasDivider(_ items: [RoomItem]) -> Bool { items.contains { if case .unread = $0 { true } else { false } } }

    /// Tells the store whether the Room is being read, scrolls to "New" once per visit, and advances or flushes `readUpTo`.
    private func readTick(_ room: PondRoomModel, _ proxy: ScrollViewProxy, _ items: [RoomItem]) {
        RoomUnreadStore.shared.setReading(projectId, reading)
        guard room.readServed else { return }
        if reading, !scrolledToNew, hasDivider(items) {
            scrolledToNew = true
            Task {
                try? await Task.sleep(for: .milliseconds(80))
                proxy.scrollTo("unread", anchor: .top)
                // Short feeds are still at the bottom after the scroll: once the position settles, read as usual.
                try? await Task.sleep(for: .milliseconds(200))
                readTick(room, proxy, items)
            }
            return
        }
        guard reading else { Task { await room.flushRead(host: model.nativeHost) }; return }
        room.advanceRead(visible: model.windowVisible && workbenchVisible, shown: shown, atBottom: atBottom, host: model.nativeHost)
    }

    // MARK: Actions

    private func session(_ id: String) -> HostSession? { model.pondDuckSession(id) }

    /// Opens the duck's tab; a closed duck is reopened. Closing the tab comes back to the room.
    private func openThread(_ sessionId: String) { openTarget(.duck(sessionId)) }

    /// A duck's tab, or its tab with its ducklings' tabs (`PondClick` decides which). When no chat is known for the duck
    /// a small note says so instead of nothing happening.
    private func openTarget(_ target: PondOpenTarget) { openTarget(target, zoomInRoom: true) }

    private func openTarget(_ target: PondOpenTarget, zoomInRoom: Bool) {
        let threads = room.feed.threads
        let plan = PondOpenResolver.plan(target, known: model.allSessions.filter { $0.source == .squeak }.map { NativeAdapter.nativeId($0) ?? $0.key.hostSessionId },
                                         open: { id in threads.first { $0.sessionId == id }?.isOpen })
        guard plan.sessionId != nil, model.openFromPond(target, pond: key, page: .room, zoomInRoom: zoomInRoom) else {
            let name = threads.first { $0.sessionId == target.duck }?.title
            openNote = PondOpenResolver.failureNote(name: name)
            Task { try? await Task.sleep(for: .seconds(4)); openNote = nil }
            return
        }
        openNote = nil
        if plan.reopen, let id = plan.sessionId, let duckId = session(id)?.duckId {
            Task { await room.setOpen(sessionId: id, duckId: duckId, open: true, host: model.nativeHost) }
        }
    }

    /// A Duck's avatar or name: `RoomProfile.duckClickTarget` decides card or chat. A card that is drawn (the Task has a work card)
    /// is scrolled to and flashed; a Task with none, or no open work at all, opens the chat.
    private func duckClick(_ target: PondOpenTarget, _ room: PondRoomModel) {
        switch RoomProfile.duckClickTarget(sessionId: target.duck, tasks: room.feed.jobs) {
        case .card(let id) where room.feed.jobs.first(where: { $0.id == id })?.card != nil: room.requestJump(to: id)
        case .card, .chat: openTarget(target)
        }
    }

    /// A press or pinch on a card: it zooms into its Duck's real chat. A card whose Duck has no chat on this Mac opens the chat as before.
    private func zoomCard(_ card: WorkCard, _ room: PondRoomModel) {
        if room.zoomIn(card: card, app: model) == .openChat { openThread(card.duck.sessionId) }
    }

    /// "Open as tab" on the zoom: the Duck's chat becomes a tab (the existing open path), and the zoom leaves with no animation.
    private func openZoomAsTab(_ room: PondRoomModel, _ items: [RoomItem]) {
        guard let zoomed = room.zoom.sessionKey else { room.zoomOut(app: model); return }
        // The chat stays loaded: it is the one the tab opens.
        room.dismissZoom(app: model, putBackChat: false)
        openTarget(.duck(model.session(zoomed).flatMap { NativeAdapter.nativeId($0) } ?? zoomed.hostSessionId), zoomInRoom: false)
    }

    /// A chip on a result card: the artifact opens in the existing artifact tab of the top strip, never inside the card or the zoom.
    private func openArtifact(_ artifact: WorkArtifact, _ room: PondRoomModel) {
        guard let key else { return }
        room.dismissZoom(app: model)
        model.openCanvas(pond: key, path: artifact.openPath)
    }

    /// Scrolls to a work card and flashes its row once.
    private func jumpToCard(_ req: PondRoomModel.CardJump, proxy: ScrollViewProxy) {
        withAnimation(reduceMotion ? nil : Motion.standard) { proxy.scrollTo(req.target, anchor: .center) }
        guard let id = req.flash else { return }
        flashCard = id
        Task {
            try? await Task.sleep(for: .milliseconds(1400))
            if flashCard == id { flashCard = nil }
        }
    }

    /// An Away line: its card (scrolled to and flashed), else the row of its post.
    private func awayJump(_ item: AwayItem, items: [RoomItem], room: PondRoomModel) {
        switch item.target {
        case .card(let id): room.requestJump(to: id)
        case .post(let postId):
            // A work card grew from this post? It took the post's place.
            if let job = room.feed.jobs.first(where: { $0.card?.postId == postId }) { room.requestJump(to: job.id); return }
            let hit = items.first { if case .group(let g) = $0 { g.messages.contains { $0.id == postId || $0.postRef == postId } } else { false } }
            if let hit { room.requestScroll(to: hit.id) }
        case nil: break
        }
    }

    /// An answer to a needs-you card goes through the chat's own send path, marked as an answer (a letter is just the letter).
    private func answer(_ sessionId: String, _ text: String) async -> String? {
        await model.answerAsk(sessionId: sessionId, text, threads: room.feed.threads)
    }

    /// A sentence when the attachments could not be prepared (nothing was sent), else nil.
    private func sendTo(_ to: RoomAddressee, _ text: String, _ items: [OutgoingAttachment]) -> String? {
        atBottom = true
        // Every message written here is a Room message with the addressee's name leading it as an @mention. The host wakes
        // the Duck with it as a Room turn and posts its answer back to the Room. (A message typed in the Duck's own chat is
        // that chat's send and stays private.)
        // A Member's message is words only for now: pictures and files stay on the Mac they were attached on.
        if member, !items.isEmpty { return "Pictures and files aren\u{2019}t shared with the Owner\u{2019}s Mac yet." }
        Task { await room.send(RoomMention.roomText(text, to: to), attachments: items, host: model.nativeHost) }
        return nil
    }
}

/// What decides the read marker: any change re-runs `readTick`.
private struct RoomReadTick: Equatable { var atBottom: Bool; var reading: Bool; var latest: Int; var unread: Bool }

/// Remembers which rows were there at the first draw, so only rows that arrive later fade in (once).
@MainActor final class RoomFadeLedger {
    private var known: Set<String> = []
    private var frozen = false
    func freeze(_ ids: [String]) { guard !frozen else { return }; frozen = true; known.formUnion(ids) }
    /// True once for a row that was not in the first draw.
    func shouldFade(_ id: String) -> Bool { frozen && known.insert(id).inserted }
}

extension View {
    /// Reports the view's height (a background reader: `onGeometryChange` needs macOS 15).
    func onGeometryChangeCompat(_ report: @escaping (CGFloat) -> Void) -> some View {
        background(GeometryReader { g in Color.clear.onAppear { report(g.size.height) }.onChange(of: g.size.height) { _, h in report(h) } })
    }
}
