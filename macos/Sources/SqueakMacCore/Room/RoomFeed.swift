import Foundation

/// One line of the room as drawn. `id` never changes for a row: a sent message keeps the id it had as a pending
/// row when the host's post replaces it, so nothing re-renders as new, vanishes or moves.
public struct RoomRow: Sendable, Equatable, Identifiable {
    public var id: String
    public var post: RoomPost
    /// Sent from here, not yet answered by the host.
    public var pending: Bool
    public var failed: Bool
    /// Typed on this Mac: stays on the right when the host's copy replaces the pending row, whatever name it carries.
    public var mine = false
}

/// What a step of the feed asks the caller to do next.
public enum RoomFeedEffect: Sendable, Equatable {
    case none
    /// A post arrived past a hole (or before the first read): read `since` this seq to fill it.
    case refetch(since: Int)
}

/// The room's rows as a reducer (the TurnTimeline discipline): idempotent by seq, append-only at the tail, older
/// pages only prepend, a gap refetches, a pending row is reconciled by the host's post and never duplicated.
public struct RoomFeed: Sendable, Equatable {
    public private(set) var rows: [RoomRow] = []
    public private(set) var latestSeq = 0
    public private(set) var loaded = false
    /// More history before the oldest row (false until a page says so by being full).
    public var hasMoreBefore = false
    public private(set) var threads: [RoomThread] = []
    /// The host's Needs-you order from the last page read (13.7b); empty when the host sent none.
    public private(set) var needsYouOrder: [String] = []
    /// The Shelf from the newest page that carried one: newest first, one item per id (`RoomShelf.ordered`).
    public private(set) var shelf: [ShelfItem] = []
    /// Room v2 turns, oldest first by start (id breaks a tie); an update replaces in place, so a row never moves.
    public private(set) var turns: [RoomTurn] = []
    /// A host that serves turns says so once (even an empty list); until then the ripples fall back to posts.
    public private(set) var servesTurns = false
    /// 19.5: replies and reactions show (see `RoomThreads.enabled`); never goes back to false within a visit.
    public private(set) var threadsOn = false
    /// Room jobs, oldest first by creation (id breaks a tie); an update replaces in place, so a line never moves.
    public private(set) var jobs: [RoomTask] = []
    /// Actions in flight and refusals, by job id (a failed "Make task" is keyed `msg:<message id>`).
    public private(set) var jobLocal: [String: RoomTaskLocal] = [:]
    /// Every question seen waiting, by `<sessionId>|<question>`, so a later "A — <option text>" can say what A was.
    public private(set) var askOptions: [String: [RoomAskOption]] = [:]
    /// A stream or branch the person picked for a job (not yet sent), by job id.
    public private(set) var jobPlace: [String: RoomTaskPlace] = [:]
    /// The Room messages the person left out of a Task (not yet sent), by Task id.
    public private(set) var taskExcluded: [String: Set<String>] = [:]
    private var seen: Set<Int> = []
    private var localCounter = 0

    public init() {}

    public var oldestSeq: Int? { rows.lazy.filter { !$0.pending || $0.post.seq > 0 }.map(\.post.seq).filter { $0 > 0 }.min() }

    // MARK: Reading

    /// The first read, or a read `since` a seq: posts are merged by seq, so a repeat changes nothing.
    @discardableResult
    public mutating func apply(page: RoomPage, pageSize: Int? = nil) -> RoomFeedEffect {
        let first = !loaded
        loaded = true
        if page.postThreads { threadsOn = true }
        setThreads(page.threads)
        needsYouOrder = page.needsYouOrder ?? []
        if let s = page.shelf { shelf = RoomShelf.ordered(s) }
        if let t = page.turns { servesTurns = true; for turn in t { upsert(turn: turn) } }
        if let j = page.tasks { for job in j { upsert(job: job) } }
        for p in page.posts.sorted(by: { $0.seq < $1.seq }) { appendReal(p) }
        latestSeq = max(latestSeq, page.latestSeq)
        if first, let pageSize { hasMoreBefore = page.posts.count >= pageSize }
        return .none
    }

    /// A post from the stream.
    public mutating func receive(_ post: RoomPost) -> RoomFeedEffect {
        guard loaded else { return .refetch(since: 0) }
        if seen.contains(post.seq) { update(post); return .none }
        // A hole: leave it out and read the range, which brings this post too.
        if latestSeq > 0, post.seq > latestSeq + 1 { return .refetch(since: latestSeq) }
        appendReal(post)
        latestSeq = max(latestSeq, post.seq)
        return .none
    }

    /// The stream's `hello`: the host is ahead of what is held.
    public func hello(latestSeq host: Int) -> RoomFeedEffect {
        loaded && host > latestSeq ? .refetch(since: latestSeq) : .none
    }

    /// An older page, newest-last. Only rows older than the oldest held are taken, in front.
    public mutating func prepend(page: RoomPage, pageSize: Int) {
        if let t = page.turns { for turn in t { upsert(turn: turn) } }
        let floor = oldestSeq ?? Int.max
        let older = page.posts.filter { $0.seq < floor && !seen.contains($0.seq) }.sorted { $0.seq < $1.seq }
        for p in older { seen.insert(p.seq) }
        rows.insert(contentsOf: older.map { RoomRow(id: $0.id, post: $0, pending: false, failed: false) }, at: 0)
        hasMoreBefore = page.posts.count >= pageSize
    }

    /// A turn from the stream or a page: new ones take their place by start time, known ones change in place.
    public mutating func upsert(turn: RoomTurn) {
        servesTurns = true
        if let i = turns.firstIndex(where: { $0.id == turn.id }) { turns[i] = turn; return }
        let at = turns.lastIndex { ($0.startedAt, $0.id) <= (turn.startedAt, turn.id) }.map { $0 + 1 } ?? 0
        turns.insert(turn, at: at)
    }

    // MARK: Jobs

    /// A job from the stream, a page or an action's answer: new ones take their place by creation, known ones change in
    /// place. An older copy never overwrites a newer one; any copy that lands ends the pending action and its refusal.
    public mutating func upsert(job: RoomTask) {
        if let i = jobs.firstIndex(where: { $0.id == job.id }) {
            // Room v3: a card keeps its newest `version`; an older copy changes nothing (not even the pending action). The version
            // only grows when the built card changes, so an equal one may still carry newer fields beside the card (replies, files,
            // plan): the newer updatedAt wins, an identical duplicate changes nothing.
            if let held = jobs[i].card, let incoming = job.card {
                if incoming.version < held.version { return }
                if incoming.version == held.version && job.updatedAt <= jobs[i].updatedAt { return }
                jobs[i] = job; jobLocal[job.id] = nil
                // A press on a split card's child moment is kept under the child's id: the parent's next version ends it too.
                if let child = held.momentTaskId { jobLocal[child] = nil }
                return
            }
            if job.updatedAt >= jobs[i].updatedAt {
                jobs[i] = job; jobLocal[job.id] = nil
                if job.state != .waiting { jobPlace[job.id] = nil; taskExcluded[job.id] = nil }
            }
            return
        }
        let at = jobs.lastIndex { ($0.createdAt, $0.id) <= (job.createdAt, job.id) }.map { $0 + 1 } ?? 0
        jobs.insert(job, at: at)
        jobLocal["msg:" + job.messageId] = nil
        jobLocal[job.id] = nil
    }

    /// "Change" on a job's place: kept until the job is handed over, sent with Go / Allow / a new duck.
    public mutating func setJobPlace(_ id: String, _ place: RoomTaskPlace?) {
        jobPlace[id] = place
        jobLocal[id]?.error = nil
    }

    /// Leaves a Room message out of a Task's discussion, or puts it back; nothing is sent until Go, Allow or a new duck.
    public mutating func setIncluded(_ messageId: String, _ included: Bool, task id: String) {
        var set = taskExcluded[id] ?? []
        if included { set.remove(messageId) } else { set.insert(messageId) }
        taskExcluded[id] = set.isEmpty ? nil : set
        jobLocal[id]?.error = nil
    }

    /// The trim that goes with Go, a new duck or Allow; nil when the person trimmed nothing.
    public func includeToSend(taskId: String, action: RoomTaskAction) -> [String]? {
        switch action {
        case .go, .newThread, .allow:
            guard let t = jobs.first(where: { $0.id == taskId }) else { return nil }
            return RoomTasks.messageIdsToSend(for: t, excluded: taskExcluded[taskId] ?? [])
        case .drop, .deny, .reroute, .approve, .continueTask, .pause, .resume, .approvePlan, .planMode, .answer, .allowRequest, .denyRequest, .ship, .changes, .retry: return nil
        }
    }

    /// What goes with an action: the person's pick, else the job's own place (the chip shows it, so it is what happens).
    public func placeToSend(jobId: String, action: RoomTaskAction) -> RoomTaskPlace? {
        switch action {
        case .go, .newThread, .allow: return jobPlace[jobId] ?? jobs.first { $0.id == jobId }?.place
        case .drop, .deny, .reroute, .approve, .continueTask, .pause, .resume, .approvePlan, .planMode, .answer, .allowRequest, .denyRequest, .ship, .changes, .retry: return nil
        }
    }

    /// The person pressed something: the line shows it at once.
    public mutating func beginJob(_ id: String, action: RoomTaskAction, title: String? = nil) {
        jobLocal[id] = RoomTaskLocal(pending: action, pendingTitle: title, error: nil)
    }

    /// The host refused or could not be reached: the pending state goes and the sentence shows inline.
    public mutating func failJob(_ id: String, message: String) {
        jobLocal[id] = RoomTaskLocal(pending: nil, pendingTitle: nil, error: message)
    }

    public mutating func clearJobLocal(_ id: String) { jobLocal[id] = nil }

    /// A Member's decision reached the cloud: the press stays in flight until the card's next version arrives (`upsert(job:)` clears it).
    public mutating func sentToOwner(_ id: String, at: Date) { jobLocal[id]?.sentAt = at }

    /// The Owner's Mac did not apply it in time: the button is pressable again, with a quiet note. Only when that press is still waiting.
    public mutating func expireMemberPress(_ id: String, now: Date) {
        guard let l = jobLocal[id], l.pending != nil, let at = l.sentAt, now.timeIntervalSince(at) >= WorkCardPresentation.memberPressWait else { return }
        jobLocal[id] = RoomTaskLocal(notDelivered: true)
    }

    /// A Member's "Make task" is waiting at the Owner's Mac: the message stops offering it until the Task arrives.
    public mutating func queueJob(_ key: String) { jobLocal[key] = RoomTaskLocal(queued: true) }

    /// The jobs' lines, keyed by the message they sit under.
    public func jobLine(forMessage id: String) -> RoomTaskLine? {
        if let j = RoomTasks.job(for: id, in: jobs) { return RoomTasks.line(for: j, local: jobLocal[j.id]) }
        if let e = jobLocal["msg:" + id]?.error { return RoomTasks.makeFailedLine(messageId: id, error: e) }
        return nil
    }

    public var claims: [RoomTasks.ClaimCard] { RoomTasks.claims(jobs: jobs, local: jobLocal, threads: threads) }

    public mutating func setThreads(_ t: [RoomThread]) {
        threads = t
        for th in t { if let a = th.ask, !a.options.isEmpty { askOptions[th.sessionId + "|" + a.question] = a.options } }
    }

    /// One thread changed (a `thread` frame: name, role, open or closed): replaced in place, or added.
    public mutating func upsert(thread: RoomThread) {
        var t = threads
        if let i = t.firstIndex(where: { $0.sessionId == thread.sessionId }) { t[i] = thread } else { t.append(thread) }
        setThreads(t)
    }

    /// A post the host sent again (a reaction, an edit): the row takes the new copy in place, so it never moves or fades again.
    private mutating func update(_ post: RoomPost) {
        if !post.reactions.isEmpty || post.threadOf != nil { threadsOn = true }
        guard let i = rows.firstIndex(where: { $0.post.id == post.id && !$0.pending }), rows[i].post != post else { return }
        rows[i].post = post
    }

    private mutating func appendReal(_ post: RoomPost) {
        if !post.reactions.isEmpty || post.threadOf != nil { threadsOn = true }
        guard !seen.contains(post.seq) else { return }
        seen.insert(post.seq)
        // The host's copy of a message sent from here (the stream can beat the POST's answer): the pending row
        // becomes it, in place, under its own id.
        if post.author.kind == .person,
            let i = rows.firstIndex(where: { $0.pending && $0.post.text == post.text && $0.post.attachments.count == post.attachments.count }) {
            // A row marked "Not sent" whose message turned up anyway was sent after all: it reads as sent.
            rows[i].post = post; rows[i].pending = false; rows[i].failed = false
            return
        }
        let row = RoomRow(id: post.id, post: post, pending: false, failed: false)
        // Real posts sit before any pending rows, which stay last.
        let tail = rows.lastIndex(where: { !$0.pending }).map { $0 + 1 } ?? 0
        rows.insert(row, at: tail)
        if post.seq > latestSeq { latestSeq = post.seq }
    }

    // MARK: Sending

    /// A pending row for text just typed; returns its id.
    public mutating func addPending(
        text: String, level: RoomLevel, author: RoomAuthor, at: Int64, attachments: [RoomAttachment] = []
    ) -> String {
        localCounter += 1
        let id = "local-\(localCounter)"
        let post = RoomPost(seq: 0, id: id, author: author, kind: .message, level: level, text: text, attachments: attachments, at: at)
        rows.append(RoomRow(id: id, post: post, pending: true, failed: false, mine: true))
        return id
    }

    /// The host accepted it: the pending row becomes the post (in place, same row id). If the stream already
    /// delivered the post, the pending row is gone and nothing is added.
    public mutating func reconcile(pendingId: String, with post: RoomPost) {
        if let i = rows.firstIndex(where: { $0.id == pendingId }) {
            if seen.contains(post.seq) {
                // The stream's copy is another row; drop the pending one only if that is truly the same post.
                if rows.contains(where: { $0.id != pendingId && $0.post.id == post.id }) { rows.remove(at: i); return }
            }
            rows[i].post = post; rows[i].pending = false; rows[i].failed = false
            seen.insert(post.seq)
            latestSeq = max(latestSeq, post.seq)
        }
    }

    public mutating func markFailed(pendingId: String) {
        if let i = rows.firstIndex(where: { $0.id == pendingId }) { rows[i].failed = true }
    }

    public mutating func retry(pendingId: String) {
        if let i = rows.firstIndex(where: { $0.id == pendingId }) { rows[i].failed = false }
    }

    public func pendingRow(_ id: String) -> RoomRow? { rows.first { $0.id == id } }
}

/// What the person sees: room posts always, agent talk only when asked.
public struct RoomFilter: Sendable, Equatable {
    public var showAgentTalk: Bool
    public init(showAgentTalk: Bool = false) { self.showAgentTalk = showAgentTalk }
    public func shows(_ row: RoomRow) -> Bool { row.post.level == .room || showAgentTalk }
}

/// Consecutive posts by one author within three minutes, drawn as one group.
public struct RoomGroup: Sendable, Equatable, Identifiable {
    /// The first row's id: a group only grows at its end, so its identity holds.
    public var id: String { rows[0].id }
    public var rows: [RoomRow]
    public var author: RoomAuthor { rows[0].post.author }
}

public enum RoomGrouping {
    public static let window: Int64 = 3 * 60 * 1000

    public static func groups(_ rows: [RoomRow], filter: RoomFilter) -> [RoomGroup] {
        var out: [RoomGroup] = []
        for row in rows where filter.shows(row) {
            if var last = out.last, sameAuthor(last.author, row.post.author), last.rows.last!.post.level == row.post.level,
                abs(row.post.at - last.rows.last!.post.at) <= window {
                last.rows.append(row)
                out[out.count - 1] = last
            } else {
                out.append(RoomGroup(rows: [row]))
            }
        }
        return out
    }

    static func sameAuthor(_ a: RoomAuthor, _ b: RoomAuthor) -> Bool {
        a.kind == b.kind && (a.id ?? a.name) == (b.id ?? b.name)
    }
}

/// What the view draws, decided here so a test can pin it.
public enum RoomPresentation {
    public struct KindLabel: Sendable, Equatable {
        public var text: String
        /// "needs you" takes the attention colour.
        public var attention: Bool
    }

    public static func kindLabel(_ post: RoomPost) -> KindLabel? {
        switch post.kind {
        case .working: KindLabel(text: "working on", attention: false)
        case .done: KindLabel(text: "done", attention: false)
        case .needs: KindLabel(text: "needs you", attention: true)
        case .handoff: KindLabel(text: "handoff", attention: false)
        case .plan: KindLabel(text: "plan", attention: false)
        case .message: nil
        }
    }

    /// "to <thread title>", when the post names a recipient the pond knows.
    public static func recipient(_ post: RoomPost, threads: [RoomThread]) -> String? {
        guard let to = post.toSessionId, !to.isEmpty else { return nil }
        let title = threads.first { $0.sessionId == to }?.title
        return "to \(title.flatMap { $0.isEmpty ? nil : $0 } ?? "a duck")"
    }

    public static func authorName(_ a: RoomAuthor) -> String {
        if !a.name.trimmingCharacters(in: .whitespaces).isEmpty { return a.name }
        switch a.kind {
        case .person: return "You"
        case .squeak: return "Squeak"
        case .agent: return "Agent"
        }
    }

    public static func initials(_ name: String) -> String {
        let parts = name.split(whereSeparator: { $0 == " " || $0 == "-" || $0 == "_" }).prefix(2)
        let s = parts.compactMap { $0.first.map { String($0).uppercased() } }.joined()
        return s.isEmpty ? "?" : s
    }

    /// Own messages sit on the right, like the person's bubbles in a chat.
    public static func alignsRight(_ a: RoomAuthor) -> Bool { a.kind == .person }

    /// "now", "4m", "2h", "3d".
    public static func relativeTime(at: Int64, now: Date) -> String {
        let s = max(0, Int(now.timeIntervalSince1970 - Double(at) / 1000))
        if s < 45 { return "now" }
        if s < 3600 { return "\(max(1, s / 60))m" }
        if s < 86_400 { return "\(s / 3600)h" }
        return "\(s / 86_400)d"
    }

    /// A chip's second line.
    public static func chipLine(_ t: RoomThread) -> String {
        t.workingOn ?? (t.state == .waiting ? "Needs you" : "Working")
    }

    /// The strip shows only threads that are working or waiting.
    public static func workingNow(_ threads: [RoomThread]) -> [RoomThread] {
        threads.filter { $0.state == .working || $0.state == .waiting }
    }

    /// Threads that are not working or waiting, newest end first: the room's quiet "Recent" list.
    public static func recent(_ threads: [RoomThread]) -> [RoomThread] {
        threads.filter { $0.state != .working && $0.state != .waiting }
            .sorted { ($0.lastAt ?? 0) > ($1.lastAt ?? 0) }
    }

    /// "finished 14m ago", "stopped 2h ago", "hit an error 3h ago"; "idle" when nothing ended.
    public static func recentLine(_ t: RoomThread, now: Date) -> String {
        let verb: String
        switch t.lastState ?? (t.state == .error ? "error" : "idle") {
        case "finished": verb = "finished"
        case "stopped": verb = "stopped"
        case "error": verb = "hit an error"
        default: return "idle"
        }
        guard let at = t.lastAt else { return verb }
        let age = relativeTime(at: at, now: now)
        return age == "now" ? "\(verb) just now" : "\(verb) \(age) ago"
    }
}
