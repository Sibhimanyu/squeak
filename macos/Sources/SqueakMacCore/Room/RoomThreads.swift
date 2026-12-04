import Foundation

// Slice 19.5: replies (a thread side panel and the "N replies" line) and reactions (a quick bar, chips). Every decision the
// views draw from is here and pure: whether any of it shows, the replies line, the reaction toggle and chip order, the words
// VoiceOver reads, and where the panel sits. The views only place what these say. With the host's flag off (`enabled` false)
// every one of them answers "nothing new", so the Room draws exactly what it did before.

public enum RoomThreads {
    // MARK: Whether any of it shows

    /// Replies and reactions show when the host says it serves them (its page names `postThreads`) or any post already carries
    /// a `threadOf` or reactions (a Member's page, which comes from the Owner's documents, names nothing). Off, nothing changes.
    public static func enabled(pageSays: Bool, posts: [RoomPost]) -> Bool {
        pageSays || posts.contains { $0.threadOf != nil || !$0.reactions.isEmpty }
    }

    /// A reply leaves the main feed for its thread's panel (a Task's updates already did, at the host).
    public static func isReply(_ post: RoomPost, threadsOn: Bool) -> Bool { threadsOn && post.threadOf != nil }

    /// What the hover pill and the VoiceOver actions offer on one message.
    public struct Offer: Equatable, Sendable {
        /// Reply opens the message's thread instead of quoting it into the composer.
        public var reply: Bool
        public var react: Bool
        public static let none = Offer(reply: false, react: false)
    }

    /// A message that is a Room post offers its thread; reacting is the Owner's (a Member's reaction has no route yet).
    public static func offer(threadsOn: Bool, isPost: Bool, member: Bool) -> Offer {
        guard threadsOn, isPost else { return .none }
        return Offer(reply: true, react: !member)
    }

    // MARK: Replies

    /// The live replies of a thread, oldest first. A deleted one does not count.
    public static func replies(to root: String, in posts: [RoomPost]) -> [RoomPost] {
        posts.filter { $0.threadOf == root && !$0.deleted }.sorted { ($0.seq, $0.id) < ($1.seq, $1.id) }
    }

    /// "3 replies · Upma, Asha", "1 reply · Upma", "5 replies · Upma, Asha +2" (two names, then how many more); nil with no replies.
    /// Names are each person once, in the order they first replied; with none known the line is the count alone.
    public static func summaryLine(count: Int, repliers: [String]) -> String? {
        guard count > 0 else { return nil }
        let head = count == 1 ? "1 reply" : "\(count) replies"
        var seen = Set<String>()
        let names = repliers.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
        guard !names.isEmpty else { return head }
        let shown = names.prefix(2).joined(separator: ", ")
        return names.count > 2 ? "\(head) \u{00B7} \(shown) +\(names.count - 2)" : "\(head) \u{00B7} \(shown)"
    }

    /// The replies line of one message: the count is the larger of what is held and what the host counted (a Task card), the names
    /// come from the replies held.
    public static func summary(replies: [RoomPost], hostCount: Int = 0, name: (RoomPost) -> String) -> String? {
        summaryLine(count: max(replies.count, hostCount), repliers: replies.map(name))
    }

    /// "Open the thread" for VoiceOver on the replies line: the line's own words, then what a press does.
    public static func summaryLabel(_ line: String) -> String { "\(line). Open the thread" }

    /// Where a reply typed in a thread goes. A Task's card takes it as a comment (the Owner's and a Member's alike, through the
    /// path that already existed); any other message takes a reply in its thread, which is the Owner's for now (a Member's reply
    /// has no route yet: the panel is read-only for them).
    public enum ReplyRoute: Equatable, Sendable { case comment, threadReply, none }
    public static func replyRoute(rootIsCard: Bool, member: Bool) -> ReplyRoute {
        if rootIsCard { return .comment }
        return member ? .none : .threadReply
    }

    /// A thread's posts as the panel shows them: the first post and the replies held in the feed together with what the host's thread
    /// read gave, each post once (the feed's copy is the newer), replies oldest first. A reply the author deleted is left out.
    public static func thread(root: String, held: [RoomPost], fetched: [RoomPost]) -> (parent: RoomPost?, replies: [RoomPost]) {
        var byId: [String: RoomPost] = [:]
        for p in fetched { byId[p.id] = p }
        for p in held { byId[p.id] = p }
        let replies = byId.values.filter { $0.threadOf == root && $0.id != root && !$0.deleted }.sorted { ($0.seq, $0.id) < ($1.seq, $1.id) }
        return (byId[root], replies)
    }

    /// The panel's rows are built by the Room's own `RoomMessages.build`, from a feed of just this thread (its posts drawn as main-feed
    /// rows, so a reply looks exactly like a message), without turns or Tasks: a Duck's updates read as its lines.
    public static func panelFeed(parent: RoomPost?, replies: [RoomPost], threads: [RoomThread]) -> RoomFeed {
        var posts = replies
        if let parent { posts.insert(parent, at: 0) }
        for i in posts.indices { posts[i].threadOf = nil }
        var feed = RoomFeed()
        feed.apply(page: RoomPage(posts: posts, latestSeq: posts.map(\.seq).max() ?? 0, threads: threads))
        return feed
    }

    /// Who wrote a reply, for the replies line: "You" for yours, a Duck by its own name, else the author's name.
    public static func authorName(_ post: RoomPost, me: String, ducks: [RoomThread]) -> String {
        if post.author.id == me { return "You" }
        if post.author.kind == .agent, let d = post.sessionId.flatMap({ sid in ducks.first { $0.sessionId == sid } }) { return d.duckName }
        return RoomPresentation.authorName(post.author)
    }

    /// The line between the first post and its replies: "4 replies" (the mock's divider).
    public static func dividerLabel(count: Int) -> String { count == 1 ? "1 reply" : "\(count) replies" }

    public static let panelTitle = "Thread"
    public static let composerPlaceholder = "Reply in thread"
    public static let closeLabel = "Close thread"
    /// Said under the panel where a Member cannot reply yet.
    public static let memberReplyLine = "Replying in a thread is the Owner\u{2019}s for now."

    // MARK: Reactions

    /// The six quick reactions, in order; 👀 and ✅ are the ones Ducks use.
    public static let quick = ["\u{1F44D}", "\u{2764}\u{FE0F}", "\u{1F602}", "\u{1F389}", "\u{1F440}", "\u{2705}"]

    /// The VoiceOver action for one quick reaction: "React with 👍".
    public static func reactActionName(_ emoji: String) -> String { "React with \(emoji)" }

    /// More emoji under the quick bar, in the picker's grid (the host takes any pictograph).
    public static let more = [
        "\u{1F600}", "\u{1F605}", "\u{1F914}", "\u{1F62E}", "\u{1F622}", "\u{1F64F}", "\u{1F44F}", "\u{1F525}", "\u{1F4AF}", "\u{1F680}",
        "\u{1F44E}", "\u{1F60D}", "\u{1F91D}", "\u{1F4AA}", "\u{2728}", "\u{1F41B}", "\u{1F9EA}", "\u{1F527}", "\u{1F4CC}", "\u{23F0}",
        "\u{1F64C}", "\u{1F60E}", "\u{1F973}", "\u{1F62C}", "\u{1F92F}", "\u{1F9E0}", "\u{1F3AF}", "\u{26A1}", "\u{1F6A7}", "\u{1F4A1}",
    ]

    /// Your reaction toggles: taken back when you already reacted with it, else added after the others. An emoji nobody holds is gone.
    public static func toggled(_ reactions: [String: [String]], emoji: String, by actor: String) -> (reactions: [String: [String]], on: Bool) {
        var out = reactions
        var who = out[emoji] ?? []
        let on: Bool
        if let i = who.firstIndex(of: actor) { who.remove(at: i); on = false } else { who.append(actor); on = true }
        out[emoji] = who.isEmpty ? nil : who
        return (out, on)
    }

    public struct Chip: Equatable, Sendable, Identifiable {
        public var emoji: String
        public var count: Int
        public var mine: Bool
        /// "You, Asha and Upma reacted with 👍" (VoiceOver and the tooltip).
        public var who: String
        /// What pressing it does.
        public var hint: String
        public var id: String { emoji }
    }

    /// The chips under a message: most reacted first; equal counts keep the quick bar's order, then the emoji's own order (the host
    /// sends a dictionary, which has no first-use order to keep). Yours reads "You".
    public static func chips(_ reactions: [String: [String]], me: String, name: (String) -> String) -> [Chip] {
        let live = reactions.filter { !$0.value.isEmpty }
        let order = Dictionary(uniqueKeysWithValues: quick.enumerated().map { ($1, $0) })
        return live.keys.sorted { a, b in
            let (ca, cb) = (live[a]!.count, live[b]!.count)
            if ca != cb { return ca > cb }
            let (oa, ob) = (order[a] ?? Int.max, order[b] ?? Int.max)
            return oa != ob ? oa < ob : a < b
        }.map { e in
            let actors = live[e]!
            let mine = actors.contains(me)
            return Chip(emoji: e, count: actors.count, mine: mine, who: whoText(emoji: e, actors: actors, me: me, name: name),
                        hint: mine ? "Takes back your reaction" : "Adds your reaction")
        }
    }

    /// "You reacted with 👍", "You and Asha reacted with 👍", "You, Asha and Upma reacted with 👍"; past three names, the rest
    /// are counted: "You, Asha, Upma and 2 others reacted with 👍". You come first.
    public static func whoText(emoji: String, actors: [String], me: String, name: (String) -> String) -> String {
        let ordered = actors.filter { $0 == me } + actors.filter { $0 != me }
        let names = ordered.map { $0 == me ? "You" : name($0) }
        let list: String
        switch names.count {
        case 0: return "No one reacted with \(emoji)"
        case 1: list = names[0]
        case 2: list = "\(names[0]) and \(names[1])"
        case 3: list = "\(names[0]), \(names[1]) and \(names[2])"
        default: list = "\(names[0]), \(names[1]), \(names[2]) and \(names.count - 3) \(names.count - 3 == 1 ? "other" : "others")"
        }
        return "\(list) reacted with \(emoji)"
    }

    /// Who an actor id is: you, a Duck (its session or Duck id), a person of the pond (by member id), else "Someone".
    public static func actorName(_ id: String, me: String, ducks: [RoomThread], people: [String: String]) -> String {
        if id == me { return "You" }
        if let d = ducks.first(where: { $0.sessionId == id || $0.duckId == id }) { return d.duckName }
        return people[id] ?? "Someone"
    }

    // MARK: The thread panel

    /// The channel mock (docs/mocks/2026-12-04/room-channel): a 320 panel beside the feed, 330 when it overlays the right edge in
    /// a narrower pane; the main feed keeps 600 at least (the mock's 1150pt window, less its 218pt sidebar, is the turning point).
    public static let panelWidth: Double = 320
    public static let panelOverWidth: Double = 330
    public static let panelMinWidth: Double = 320
    public static let feedMinWidth: Double = 600

    public enum Placement: Equatable, Sendable {
        /// Beside the feed, taking this width from it.
        case beside(width: Double)
        /// Over the feed's right edge (a narrow Room, e.g. with the roster open): the feed does not move or resize.
        case over(width: Double)
        public var width: Double { switch self { case .beside(let w), .over(let w): w } }
    }

    /// Where the panel goes in a Room page `roomWidth` wide. The roster is a column of its own outside this page, so it never
    /// shares these points: when it is open the page is narrower and the panel simply gets the smaller answer.
    public static func placement(roomWidth: Double) -> Placement {
        let spare = roomWidth - feedMinWidth
        if spare >= panelMinWidth { return .beside(width: min(panelWidth, spare)) }
        return .over(width: max(0, min(panelOverWidth, roomWidth)))
    }

    /// One thread is open at a time: opening another replaces it; Esc or the close button closes. Neither touches the main feed.
    public static func opening(_ id: String, current _: String?) -> String? { id }
    public static func closing(current _: String?) -> String? { nil }
}
