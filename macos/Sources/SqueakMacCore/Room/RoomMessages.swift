import Foundation

// The pond room as a group chat with the ducks (draft A). Pure: the view only draws what `RoomMessages.build` returns.
// One conversation, oldest to newest. Rows are append-only and id-stable: a turn that changes redraws the same message
// (ids are derived from the turn, post or job, never from position), and a group's id is its first message's.

public struct RoomMessageAuthor: Sendable, Equatable {
    public enum Kind: Sendable, Equatable { case me, person, duck }
    public var kind: Kind
    /// What consecutive messages are grouped by.
    public var key: String
    public var name: String
    public var sessionId: String?
    public var agent: String?
    /// "Claude", "Codex".
    public var agentLabel: String?

    public static let me = RoomMessageAuthor(kind: .me, key: "me", name: "You")
    public static func person(_ name: String) -> RoomMessageAuthor { .init(kind: .person, key: "p:" + name.lowercased(), name: name) }
    public static func duck(_ t: RoomThread?, sessionId: String, fallbackName: String, agent: String?) -> RoomMessageAuthor {
        let a = t?.agent ?? agent
        return .init(kind: .duck, key: "d:" + sessionId, name: t?.duckName ?? (fallbackName.isEmpty ? "Duck" : fallbackName), sessionId: sessionId, agent: a, agentLabel: RoomDucks.agentLabel(a))
    }
}

public struct RoomAskCard: Sendable, Equatable {
    public var sessionId: String
    public var name: String
    public var question: String
    public var options: [RoomAskOption]
    /// The Duck is waiting on its question tool: answering sends that request's answer, and "write a different message" opens its chat.
    public var requestId: String? = nil
    /// The host's format and urgency, carried for drawing (`RoomAskPlan`).
    public var format: RoomAskFormat? = nil
    public var urgency: RoomAskUrgency? = nil
}

/// A duck offering to take a job, or asking to take it after its turn.
public struct RoomOffer: Sendable, Equatable {
    public var jobId: String
    public var text: String
    public var buttons: [RoomTaskButton]
    /// Other ducks the person may pick instead of the suggested one (a menu beside Go).
    public var candidates: [RoomTaskTarget]
    /// Words that replace the buttons while an action is in flight or after it was taken ("Handing over\u{2026}", "Allowed").
    public var note: String?
    public var error: String?
    public var isClaim: Bool
    /// Where the work happens, with Change; nil when the pond has no streams.
    public var place: RoomPlaceChip? = nil
}

public enum RoomPart: Sendable, Equatable {
    public enum Tone: Sendable, Equatable { case normal, attention, failed }
    case text(String, Tone)
    /// "7 files \u{00B7} 4m 20s": opens the duck's tab.
    case chip(sessionId: String, text: String)
    case ducklings(RoomDucklings)
    case ask(RoomAskCard)
    case offer(RoomOffer)
    /// A Duck's post as a card (spec 17): drawn by `RoomCardView`; `fullBody` is what Details opens when the card has no write-up.
    case card(RoomCard, fullBody: String?)
}

public struct RoomMessage: Sendable, Equatable, Identifiable {
    public var id: String
    public var at: Int64
    public var author: RoomMessageAuthor
    public var parts: [RoomPart]
    public var pending = false
    public var failed = false
    /// The room post a person's text came from: "Make task" and Retry act on it.
    public var postId: String?
    public var canMakeTask = false
    /// The duck this person's message went to (its turn's duck, or the job's handed duck); nil when it went to none.
    public var goesTo: String?
    /// A person's pictures and files (drawn under the words).
    public var attachments: [RoomAttachment] = []
    /// The host's bare turn id this message belongs to (a Duck's reply, or the prompt a person's words became), so a tap opens
    /// that Duck's chat at the turn. Nil when the host names none.
    public var turnId: String?
    /// The host wrote this Duck message itself because the Duck did not post one.
    public var fallback = false
    /// 19.5: the Room post this message is (a person's or a Duck's own words), the thread it opens and what it takes reactions on;
    /// nil for a line made from a turn or a Task.
    public var postRef: String?
    public var reactions: [String: [String]] = [:]
    /// 19.7: the Pond feed seq of the post this message is (nil for a line made from a turn or a Task): what `readUpTo` is measured in.
    public var seq: Int?
    /// 19.7 (flag `roomPostThreads`): the post @mentions the person; its row is tinted and says "mentions you".
    public var mentionsYou = false
}

public struct RoomMessageGroup: Sendable, Equatable, Identifiable {
    public var id: String { messages[0].id }
    public var author: RoomMessageAuthor
    public var messages: [RoomMessage]
    public var at: Int64 { messages[0].at }
    /// My own messages show their time once, under the last bubble.
    public var lastAt: Int64 { messages[messages.count - 1].at }
}

/// Squeak never speaks as a person: its only words are these quiet centred lines.
public struct RoomSystemLine: Sendable, Equatable, Identifiable {
    public var id: String
    public var at: Int64
    public var text: String
    public var jobId: String?
    public var buttons: [RoomTaskButton]
    public var error: String?
    public var note: String?
    /// The duck whose tab the line opens (a handoff opens the duck it went to); nil for a line about no duck.
    public var opens: String?
    public var place: RoomPlaceChip? = nil
    /// A Task drawn with its state (title, Waiting / Working / ..., the messages it carries); `text` is its title then.
    public var task: RoomTaskCard? = nil
    /// A duck's note to another duck: drawn as a card (avatar, name, "to", time, Markdown), not as a quiet line.
    public var handoff: RoomHandoff? = nil
    /// A duck's state-change line, or its plan card.
    public var status: RoomStatusLine? = nil
    /// The same duck's earlier state lines this row folded (oldest first); see `RoomFold`.
    public var earlier: [RoomSystemLine] = []
    /// Squeak's one-line trace of a Duck's direct-chat turn (`RoomPost.isTrace`): a system line with the Duck's tiny avatar and no header.
    public var trace: RoomTrace? = nil
}

/// "Upma changed the timer for Sibhi": a trace of a turn. It is a system line (left aligned, a mini avatar, no name or time header),
/// never part of the Duck's message group; Details opens the Duck's chat at `turnId`.
public struct RoomTrace: Sendable, Equatable {
    public var sessionId: String
    public var name: String
    public var agent: String?
    public var text: String
    /// The host's bare turn id Details goes to; nil when the post names none.
    public var turnId: String?
}

/// A line that opens and closes: closed by default, one tap opens it. Pure state so the drawing is testable.
public struct RoomDisclosure: Sendable, Equatable {
    public var isOpen: Bool
    public init(startsOpen: Bool = false) { isOpen = startsOpen }
    public mutating func toggle() { isOpen.toggle() }
}

/// A duck's state change as one short line (took it, blocked, finished) or its spec+plan card. The detail shows only
/// when the line is opened; a line with no detail has nothing to open.
public struct RoomStatusLine: Sendable, Equatable {
    public enum Kind: Sendable, Equatable { case took, blocked, done, plan, stream }
    public var kind: Kind
    public var sessionId: String?
    public var name: String
    public var agent: String?
    public var summary: String
    public var detail: String?
    /// The post a comment on this card goes to (`replyTo`); set for a plan card only.
    public var commentTarget: String?
    /// The canvases a done line carries, each a card that opens it.
    public var canvases: [RoomCanvasCard] = []
    /// A stream line's whole words after the Duck's name ("joined Stream Login"); the line's verb.
    public var phrase: String? = nil
    public var isExpandable: Bool { !(detail ?? "").isEmpty }
    /// Always closed at first.
    public var disclosure: RoomDisclosure { RoomDisclosure(startsOpen: false) }
    public var verb: String {
        switch kind { case .took: "took it"; case .blocked: "is blocked"; case .done: "finished"; case .plan: "posted a plan"; case .stream: phrase ?? "joined a Stream" }
    }
    public static func kind(of post: RoomPostKind) -> Kind? {
        switch post { case .working: .took; case .needs: .blocked; case .done: .done; case .plan: .plan; case .message, .handoff: nil }
    }

    /// Squeak's own Stream lines ("created Stream Login", "joined Stream Login", "left Stream Login") that the host posts under the
    /// Duck's name when it opens, joins or leaves a Stream. Anything else Squeak says stays out of the Room.
    public static func isStreamLine(_ text: String) -> Bool {
        ["created Stream ", "joined Stream ", "left Stream "].contains { text.hasPrefix($0) && text.count > $0.count }
    }
}

/// A duck-to-duck note. `body` is the whole note, drawn in full like any message.
public struct RoomHandoff: Sendable, Equatable {
    public var fromSessionId: String?
    public var from: String
    public var agent: String?
    /// The receiving duck's name; nil when the post names none ("to another duck").
    public var to: String?
    public var body: String
    /// The sender's one-or-two-sentence summary; nil makes the line from `body` (see `line`).
    public var summary: String? = nil
    /// The whole original message, when the host keeps it beside a clipped `body`.
    public var fullBody: String? = nil
}

public enum RoomItem: Sendable, Equatable, Identifiable {
    case day(id: String, label: String)
    case group(RoomMessageGroup)
    case system(RoomSystemLine)
    /// "3 new": drawn once, before the first thing you have not seen (`RoomUnread`).
    case unread(count: Int)
    /// Room v3: a Task a Duck holds, as its work card; it takes the place of the post it grew from.
    case work(RoomWorkRow)

    public var id: String {
        switch self {
        case .day(let id, _): id
        case .group(let g): "g:" + g.id
        case .system(let s): s.id
        case .unread: "unread"
        case .work(let w): w.id
        }
    }

    /// When it last changed (ms; a group: its newest message); nil for a separator.
    public var at: Int64? {
        switch self { case .day, .unread: nil; case .group(let g): g.lastAt; case .system(let s): s.at; case .work(let w): w.at }
    }
}

/// One line at the bottom per working duck.
public struct RoomWorkingLine: Sendable, Equatable, Identifiable {
    public var id: String { sessionId }
    public var sessionId: String
    public var name: String
    public var agent: String?
    /// "updating the layout builder \u{00B7} 3 of 5"; nil when the host says neither.
    public var detail: String?
    public var spoken: String { "\(name) is working" + (detail.map { ", " + $0 } ?? "") }
}

public enum RoomMessages {
    public static let groupGap: Int64 = 5 * 60 * 1000

    private struct Entry {
        enum Content { case message(RoomMessage), system(RoomSystemLine), work(RoomWorkRow) }
        var at: Int64
        var order: Int
        var content: Content
        var id: String {
            switch content { case .message(let m): m.id; case .system(let s): s.id; case .work(let w): w.id }
        }
    }

    public static func build(
        feed: RoomFeed, now: Date = Date(), calendar: Calendar = .current, owner: String? = nil, filesFor: (String) -> Int? = { _ in nil },
        memberView: Bool = false, selfId: String? = nil, canMakeMemberTask: Bool = true,
        mentionNames: [String] = []
    ) -> [RoomItem] {
        var entries: [Entry] = []
        let threads = Dictionary(feed.threads.map { ($0.sessionId, $0) }, uniquingKeysWith: { a, _ in a })
        func author(_ sessionId: String, _ title: String, _ agent: String?) -> RoomMessageAuthor {
            .duck(threads[sessionId], sessionId: sessionId, fallbackName: title, agent: agent)
        }
        func add(_ m: RoomMessage, order: Int) { entries.append(Entry(at: m.at, order: order, content: .message(m))) }

        // A turn handed over by a job already has its prompt in the room: the person's message above it.
        let jobTurns = Set(feed.jobs.compactMap { $0.handedTo.flatMap(RoomTasks.turnRowId) })
        // Room v3: a Task a Duck holds is one card that takes its post's place; the card's own first turn and the Task's old card
        // line are not drawn beside it.
        // A sub-Task that arrives with a card of its own (a stale copy) is drawn by its parent's card, not as a second card.
        let childIds = Set(feed.jobs.flatMap { $0.card?.children.map(\.taskId) ?? [] })
        let heldJobs = feed.jobs.filter { $0.card != nil && !childIds.contains($0.id) }
        // A card sits by its own immutable time among the loaded rows, whether or not its post is loaded. One older than the oldest
        // loaded row (with older pages still to come) waits for them, then appears in place above the viewport.
        let oldestRowAt = feed.rows.map(\.post.at).filter { $0 > 0 }.min()
        func cardAt(_ job: RoomTask, _ card: WorkCard) -> Int64 { card.startedAt > 0 ? card.startedAt : job.createdAt }
        let shownJobs = heldJobs.filter { job in
            guard let card = job.card, let oldest = oldestRowAt, feed.hasMoreBefore else { return true }
            return cardAt(job, card) >= oldest
        }
        let cardPosts = Set(shownJobs.compactMap { $0.card?.postId })
        let cardTurns = Set(heldJobs.compactMap { $0.handedTo.flatMap(RoomTasks.turnRowId) })
        // The newest turn of each thread: the one a waiting question belongs to, and the one the app's own file count fits.
        var newest: [String: RoomTurn] = [:]
        for t in feed.turns where (newest[t.sessionId]?.startedAt ?? Int64.min) <= t.startedAt { newest[t.sessionId] = t }
        var askedSessions = Set<String>()

        for t in feed.turns where !cardTurns.contains(t.id) {
            let thread = threads[t.sessionId]
            if !jobTurns.contains(t.id), let text = promptText(t, feed: feed) {
                let who: RoomMessageAuthor = RoomRipples.isOwner(t.author, owner: owner) ? .me : .person(t.author.name.isEmpty ? "Someone" : t.author.name)
                var asked = RoomMessage(id: "t:\(t.id):q", at: t.startedAt, author: who, parts: [.text(text, .normal)])
                asked.goesTo = t.sessionId
                asked.turnId = RoomTurnId.bare(t.id, session: t.sessionId)
                add(asked, order: 0)
            }
            // A Duck's question shows in the Room whether it is waiting on it or ended its turn on it (a question card in the chat).
            let asking = (thread?.state == .waiting || thread?.ask != nil) && newest[t.sessionId]?.id == t.id
            let a = author(t.sessionId, t.threadTitle, t.agent)
            if asking {
                askedSessions.insert(t.sessionId)
                var ask = RoomMessage(id: "t:\(t.id):a", at: t.endedAt ?? t.startedAt, author: a, parts: [askPart(thread!, fallback: t)])
                ask.turnId = RoomTurnId.bare(t.id, session: t.sessionId)
                add(ask, order: 1)
            } else if let o = t.outcome {
                var parts: [RoomPart] = []
                let line = RoomRipples.outcomeLine(t, asking: false)
                parts.append(.text(line.text, o == .error ? .failed : .normal))
                let files = t.filesChanged ?? (newest[t.sessionId]?.id == t.id ? filesFor(t.sessionId) : nil)
                if let chip = chipText(files: files, ms: t.durationMs ?? t.endedAt.map { $0 - t.startedAt }) { parts.append(.chip(sessionId: t.sessionId, text: chip)) }
                if let d = t.ducklings, d.count > 0 { parts.append(.ducklings(d)) }
                var reply = RoomMessage(id: "t:\(t.id):a", at: t.endedAt ?? t.startedAt, author: a, parts: parts)
                reply.turnId = RoomTurnId.bare(t.id, session: t.sessionId)
                add(reply, order: 1)
            }
        }
        // A waiting question with no turn (a host that serves none, or a turn off the page).
        for th in feed.threads where (th.state == .waiting || th.ask != nil) && !askedSessions.contains(th.sessionId) {
            let at = th.turnStartedAt ?? th.workingOnAt ?? th.lastAt ?? 0
            let a = author(th.sessionId, th.title, th.agent)
            let part: RoomPart = th.ask.map { _ in askPart(th, fallback: nil) } ?? .text(th.workingOn ?? "Waiting on you", .attention)
            add(RoomMessage(id: "ask:\(th.sessionId)", at: at, author: a, parts: [part]), order: 1)
        }

        let postsById = Dictionary(feed.rows.map { ($0.post.id, $0) }, uniquingKeysWith: { a, _ in a })
        for r in feed.rows {
            let p = r.post
            if cardPosts.contains(p.id) { continue }
            // 19.5: a reply is in its thread's panel, not in the main feed.
            if RoomThreads.isReply(p, threadsOn: feed.threadsOn) { continue }
            if p.kind == .handoff || (p.level == .agents && p.author.kind != .person) || (p.author.kind == .agent && p.toSessionId != nil) {
                if p.kind == .handoff || p.toSessionId != nil {
                    let from = p.sessionId.flatMap { threads[$0]?.duckName } ?? RoomPresentation.authorName(p.author)
                    let to = p.toName ?? p.toSessionId.flatMap { threads[$0]?.duckName }
                    let note = RoomHandoff(
                        fromSessionId: p.sessionId, from: from, agent: p.sessionId.flatMap { threads[$0]?.agent }, to: to,
                        body: p.text.trimmingCharacters(in: .whitespacesAndNewlines), summary: p.summary, fullBody: p.fullBody)
                    entries.append(Entry(at: p.at, order: 0, content: .system(RoomSystemLine(
                        id: r.id, at: p.at, text: note.spoken, jobId: nil, buttons: [],
                        opens: p.toSessionId ?? p.sessionId, handoff: note))))
                }
            } else if feed.servesTurns, p.level == .room, p.author.kind == .agent, let kind = RoomStatusLine.kind(of: p.kind) {
                // A duck's state change (took it, blocked, finished) or plan card: one line, detail on a tap.
                let sid = p.sessionId
                let name = sid.flatMap { threads[$0]?.duckName } ?? RoomPresentation.authorName(p.author)
                let status = RoomStatusLine(
                    kind: kind, sessionId: sid, name: name, agent: sid.flatMap { threads[$0]?.agent }, summary: p.text,
                    detail: p.detail, commentTarget: kind == .plan && (!memberView || canMakeMemberTask) ? p.id : nil, canvases: kind == .done ? p.canvases : [])
                entries.append(Entry(at: p.at, order: 1, content: .system(RoomSystemLine(
                    id: r.id, at: p.at, text: "\(name) \(status.verb): \(p.text)", jobId: nil, buttons: [], opens: sid, status: status))))
            } else if p.author.kind == .squeak, p.level == .room, p.kind == .message, let sid = p.sessionId, RoomStatusLine.isStreamLine(p.text) {
                // A Duck opened, joined or left a Stream: a quiet moment line under the Duck's name, like its other state lines.
                let name = threads[sid]?.duckName ?? RoomPresentation.authorName(p.author)
                let status = RoomStatusLine(kind: .stream, sessionId: sid, name: name, agent: threads[sid]?.agent, summary: "", phrase: p.text)
                entries.append(Entry(at: p.at, order: 1, content: .system(RoomSystemLine(
                    id: r.id, at: p.at, text: "\(name) \(p.text)", jobId: nil, buttons: [], opens: sid, status: status))))
            } else if p.author.kind == .person, p.level == .room {
                // A Member's own messages (from any of their Macs) are theirs by member id; the Owner's are "owner" only on the Owner's Mac.
                let mine = r.mine || r.pending || ["You"].contains(p.author.name) || p.author.id == "me"
                    || (!memberView && p.author.id == "owner") || (selfId != nil && p.author.id == selfId)
                var m = RoomMessage(
                    id: r.id, at: p.at > 0 ? p.at : Int64(now.timeIntervalSince1970 * 1000),
                    author: mine ? .me : .person(RoomPresentation.authorName(p.author)), parts: p.text.isEmpty && !p.attachments.isEmpty ? [] : [.text(p.text, .normal)])
                m.attachments = p.attachments
                if !r.pending { m.postRef = p.id; m.reactions = p.reactions; m.seq = p.seq }
                m.mentionsYou = feed.threadsOn && !mine && RoomMentionYou.mentions(p.text, names: mentionNames)
                m.pending = r.pending; m.failed = r.failed; m.postId = p.id
                // A Member can make a Task from a message (queued for the Owner's Mac, where it may wait for approval) when they
                // may post at all; dropping and approving stay with the Owner.
                m.canMakeTask = (!memberView || canMakeMemberTask) && feed.jobLocal["msg:" + p.id]?.queued != true
                    && RoomTasks.canMakeTask(r, jobs: feed.jobs)
                m.goesTo = feed.jobs.first { $0.messageId == p.id && $0.handedTo != nil }?.handedTo?.sessionId ?? p.toSessionId
                m.turnId = p.turnId.map { RoomTurnId.bare($0, session: m.goesTo ?? "") }
                add(m, order: 0)
            } else if p.level == .room, p.author.kind == .agent, p.kind == .message || !feed.servesTurns {
                // A duck speaking in the room (or, from a host without turns, its working / done / needs line).
                let sid = p.sessionId ?? ""
                let a = author(sid, p.author.name, nil)
                let tone: RoomPart.Tone = p.kind == .needs ? .attention : .normal
                if p.isTrace {
                    // A trace is a system line, not the Duck's own message: it never joins (or breaks) the Duck's group.
                    let name = threads[sid]?.duckName ?? (p.author.name.isEmpty ? "Duck" : p.author.name)
                    let trace = RoomTrace(sessionId: sid, name: name, agent: threads[sid]?.agent ?? a.agent, text: p.text,
                                          turnId: p.turnId.map { RoomTurnId.bare($0, session: sid) })
                    entries.append(Entry(at: p.at, order: 1, content: .system(RoomSystemLine(
                        id: r.id, at: p.at, text: p.text, jobId: nil, buttons: [], opens: sid.isEmpty ? nil : sid, trace: trace))))
                    continue
                }
                let part: RoomPart = p.card.map { .card($0, fullBody: p.fullBody) } ?? .text(p.text, tone)
                var said = RoomMessage(id: r.id, at: p.at, author: a, parts: [part])
                said.turnId = p.turnId.map { RoomTurnId.bare($0, session: sid) }
                said.fallback = p.fallback
                said.postRef = p.id; said.reactions = p.reactions; said.seq = p.seq
                said.mentionsYou = feed.threadsOn && RoomMentionYou.mentions(p.text, names: mentionNames)
                add(said, order: 1)
            }
        }

        for job in feed.jobs {
            let postAt = postsById[job.messageId]?.post.at ?? 0
            let at = max(job.createdAt, postAt)
            let local = feed.jobLocal[job.id]
            if job.card != nil { continue }
            // Every Task shows with its state; a dropped one leaves.
            if var card = RoomTasks.card(for: job, among: feed.jobs, local: local, excluded: feed.taskExcluded[job.id] ?? [], memberView: memberView) {
                if memberView { card.canDrop = false }
                card.messageId = job.messageId; card.replyCount = job.replyCount
                entries.append(Entry(at: at, order: 1, content: .system(RoomSystemLine(
                    id: "task:\(job.id)", at: at, text: card.title, jobId: nil, buttons: [], opens: card.opens, task: card))))
            }
            if let claim = job.claim, claim.status != .denied, job.state == .waiting || job.state == .working {
                if let m = claimMessage(job, claim: claim, local: local, threads: threads, at: max(at, claim.at), place: RoomPlaces.chip(for: job, chosen: feed.jobPlace[job.id])) { add(m, order: 2) }
                if claim.status == .asking { continue }
            }
            if job.state == .waiting {
                if let pend = local?.pending, pend == .drop { continue }
                // A Member's Task waits for the Owner: the Owner gets Approve / Drop, the Member only the card's words.
                if !job.proposed, let who = job.approvalName {
                    if !memberView { entries.append(Entry(at: at, order: 2, content: .system(approvalLine(job, who: who, local: local, at: at)))) }
                    continue
                }
                // Members never act on a Task (Go and Start run on the Owner's Mac): they see its card.
                if memberView { continue }
                if let s = job.suggestion {
                    add(offerMessage(job, target: s, local: local, threads: threads, at: at, place: RoomPlaces.chip(for: job, chosen: feed.jobPlace[job.id])), order: 2)
                } else {
                    entries.append(Entry(at: at, order: 2, content: .system(noDuckLine(job, local: local, at: at, place: RoomPlaces.chip(for: job, chosen: feed.jobPlace[job.id])))))
                }
            }
        }
        // Room v3 work cards: placed by the card's own start time (else its Task's creation), both immutable, so a card never moves
        // when its post loads, when older pages load, or when it updates. Its post's own row is not drawn.
        for job in shownJobs {
            guard let card = job.card else { continue }
            let at = cardAt(job, card)
            let row = RoomWorkRow(card: card, at: at, local: feed.jobLocal[job.id] ?? card.momentTaskId.flatMap { feed.jobLocal[$0] }, folded: false)
            entries.append(Entry(at: at, order: 1, content: .work(row)))
        }
        // "Make task" refused: no job exists yet, so the line hangs off the message.
        for (key, l) in feed.jobLocal where key.hasPrefix("msg:") {
            guard let e = l.error else { continue }
            let id = String(key.dropFirst(4))
            let at = postsById[id]?.post.at ?? 0
            entries.append(Entry(at: at, order: 2, content: .system(RoomSystemLine(id: "jobmsg:" + id, at: at, text: "Not made a task", jobId: nil, buttons: [], error: e))))
        }

        entries.sort { ($0.at, $0.order, $0.id) < ($1.at, $1.order, $1.id) }
        return assemble(entries, now: now, calendar: calendar)
    }

    // MARK: Pieces

    static func promptText(_ t: RoomTurn, feed: RoomFeed) -> String? {
        if let a = t.answer {
            if let o = a.option?.trimmingCharacters(in: .whitespacesAndNewlines), !o.isEmpty { return "\(a.letter.uppercased()) \u{2014} \(o)" }
            let opts = feed.askOptions[t.sessionId + "|" + a.question]
            if let text = opts?.first(where: { $0.letter.caseInsensitiveCompare(a.letter) == .orderedSame })?.text, !text.isEmpty {
                return "\(a.letter.uppercased()) \u{2014} \(text)"
            }
            return a.letter.uppercased()
        }
        let p = t.prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        return p.isEmpty ? nil : p
    }

    static func askPart(_ th: RoomThread, fallback: RoomTurn?) -> RoomPart {
        let q = th.ask?.question ?? ""
        let text = q.isEmpty ? (fallback?.outcomeText ?? th.workingOn ?? "Waiting on you") : q
        if let a = th.ask, !a.options.isEmpty || !q.isEmpty {
            return .ask(RoomAskCard(sessionId: th.sessionId, name: th.duckName, question: text, options: a.options, requestId: a.requestId, format: a.format, urgency: a.urgency))
        }
        return .text(text, .attention)
    }

    /// "7 files \u{00B7} 4m 20s"; nil when neither is known.
    public static func chipText(files: Int?, ms: Int64?) -> String? {
        var parts: [String] = []
        if let f = files, f > 0 { parts.append(RoomRipples.fileCount(f)) }
        if let ms, ms > 0 { parts.append(RoomRipples.duration(ms: ms)) }
        return parts.isEmpty ? nil : parts.joined(separator: " \u{00B7} ")
    }

    /// "handed 2 pieces to ducklings".
    public static func ducklingsLine(_ d: RoomDucklings) -> String {
        "handed \(d.count) \(d.count == 1 ? "piece" : "pieces") to ducklings"
    }

    static func shorten(_ s: String, _ n: Int) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.count <= n ? t : String(t.prefix(n - 1)) + "\u{2026}"
    }

    static func offerMessage(_ job: RoomTask, target s: RoomTaskTarget, local: RoomTaskLocal?, threads: [String: RoomThread], at: Int64, place: RoomPlaceChip? = nil) -> RoomMessage {
        let a = RoomMessageAuthor.duck(threads[s.sessionId], sessionId: s.sessionId, fallbackName: s.title, agent: nil)
        let words = s.pitch.map { "I can take this \u{2014} I \($0)." } ?? "I can take this."
        var note: String?
        var buttons = [
            RoomTaskButton(id: "go", title: "Go", role: .primary, action: .go(sessionId: s.sessionId)),
            RoomTaskButton(id: "note", title: "Not now", role: .secondary, action: .drop),
        ]
        if let p = local?.pending {
            switch p {
            case .go: note = "Handing over\u{2026}"; buttons = []
            case .newThread: note = "Starting a new duck\u{2026}"; buttons = []
            case .drop, .allow, .deny, .reroute, .approve, .continueTask, .pause, .resume, .approvePlan, .planMode, .answer, .allowRequest, .denyRequest, .ship, .changes, .retry: break
            }
        }
        let others = job.candidates.filter { $0.sessionId != s.sessionId }
        return RoomMessage(
            id: "job:\(job.id):offer", at: at, author: a,
            parts: [.offer(RoomOffer(jobId: job.id, text: words, buttons: buttons, candidates: others, note: note, error: local?.error, isClaim: false, place: place))])
    }

    static func claimMessage(_ job: RoomTask, claim: RoomTaskClaim, local: RoomTaskLocal?, threads: [String: RoomThread], at: Int64, place: RoomPlaceChip? = nil) -> RoomMessage? {
        let a = RoomMessageAuthor.duck(threads[claim.sessionId], sessionId: claim.sessionId, fallbackName: claim.title, agent: nil)
        var words = "I\u{2019}d like to take \u{201C}\(shorten(job.text, 80))\u{201D} after this"
        if var e = claim.eta?.trimmingCharacters(in: .whitespaces), !e.isEmpty {
            if e.hasPrefix("~") { e.removeFirst(); e = e.trimmingCharacters(in: .whitespaces) }
            words += " \u{2014} about \(e)"
        }
        words += "."
        var buttons = [
            RoomTaskButton(id: "allow", title: "Allow", role: .primary, action: .allow),
            RoomTaskButton(id: "deny", title: "No", role: .secondary, action: .deny),
        ]
        var note: String?
        if claim.status == .allowed { buttons = []; note = "Allowed" }
        else if let p = local?.pending, p == .allow || p == .deny { buttons = []; note = p == .allow ? "Allowed" : "Okay, not now" }
        return RoomMessage(
            id: "job:\(job.id):claim", at: at, author: a,
            parts: [.offer(RoomOffer(jobId: job.id, text: words, buttons: buttons, candidates: [], note: note, error: local?.error, isClaim: true, place: place))])
    }

    /// "Aarav asked for this task \u{2014}  [Approve] [Drop]": the Owner lets a Member's Task go ahead, or drops it.
    static func approvalLine(_ job: RoomTask, who: String, local: RoomTaskLocal?, at: Int64) -> RoomSystemLine {
        var buttons = [
            RoomTaskButton(id: "approve", title: "Approve", role: .primary, action: .approve),
            RoomTaskButton(id: "note", title: "Drop", role: .quiet, action: .drop),
        ]
        var note: String?
        if local?.pending == .approve { buttons = []; note = "Approving\u{2026}" }
        return RoomSystemLine(
            id: "job:\(job.id):approve", at: at, text: "\(who) asked for this task \u{2014}", jobId: job.id, buttons: buttons,
            error: local?.error, note: note)
    }

    static func noDuckLine(_ job: RoomTask, local: RoomTaskLocal?, at: Int64, place: RoomPlaceChip? = nil) -> RoomSystemLine {
        var buttons = [
            RoomTaskButton(id: "start", title: "Start a new duck", role: .secondary, action: .newThread),
            RoomTaskButton(id: "note", title: "Drop", role: .quiet, action: .drop),
        ]
        var note: String?
        if local?.pending == .newThread { buttons = []; note = "Starting a new duck\u{2026}" }
        return RoomSystemLine(id: "job:\(job.id):sys", at: at, text: "No duck fits this task \u{2014}", jobId: job.id, buttons: buttons, error: local?.error, note: note, place: place)
    }

    private static func assemble(_ entries: [Entry], now: Date, calendar: Calendar) -> [RoomItem] {
        var out: [RoomItem] = []
        var lastDay: DateComponents?
        var open: RoomMessageGroup?
        func close() { if let g = open { out.append(.group(g)); open = nil } }
        for e in entries {
            let day = calendar.dateComponents([.year, .month, .day], from: Date(timeIntervalSince1970: Double(e.at) / 1000))
            if e.at > 0, day != lastDay {
                close()
                lastDay = day
                out.append(.day(id: "day-\(day.year ?? 0)-\(day.month ?? 0)-\(day.day ?? 0)", label: RoomDayLabel.divider(e.at, now: now, calendar: calendar)))
            }
            switch e.content {
            case .system(let s): close(); out.append(.system(s))
            case .work(let w): close(); out.append(.work(w))
            case .message(let m):
                if var g = open, RoomRowPlan.continuesGroup(sameAuthor: g.author.key == m.author.key, gapMs: m.at - g.messages[g.messages.count - 1].at) {
                    g.messages.append(m); open = g
                } else {
                    close(); open = RoomMessageGroup(author: m.author, messages: [m])
                }
            }
        }
        close()
        return out
    }

    // MARK: Working

    /// One line per working duck, oldest turn first (the start does not change while a turn runs, so a line never jumps).
    public static func working(feed: RoomFeed) -> [RoomWorkingLine] {
        feed.threads.filter { $0.state == .working }
            .sorted { (($0.turnStartedAt ?? 0), $0.duckName, $0.sessionId) < (($1.turnStartedAt ?? 0), $1.duckName, $1.sessionId) }
            .map { t in
                var bits: [String] = []
                if let w = t.workingOn, !w.isEmpty { bits.append(w) }
                if let p = t.progress { bits.append("\(p.current) of \(p.total)") }
                return RoomWorkingLine(sessionId: t.sessionId, name: t.duckName, agent: t.agent, detail: bits.isEmpty ? nil : bits.joined(separator: " \u{00B7} "))
            }
    }
}

/// The host's turn ids come as `<sessionId>:<turnId>` (a feed turn's id) or the bare turn id (a chat's own); the chat is
/// found by the bare one.
public enum RoomTurnId {
    public static func bare(_ id: String, session: String) -> String {
        let prefix = session + ":"
        return !session.isEmpty && id.hasPrefix(prefix) ? String(id.dropFirst(prefix.count)) : id
    }
}
