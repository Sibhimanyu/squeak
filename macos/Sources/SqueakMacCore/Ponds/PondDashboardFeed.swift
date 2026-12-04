import Foundation

// DESIGN.md 8.12, the Pond Dashboard's body (mock pond-dashboard-v2): the header's summary line and primary-button rule, the feed
// (Needs you, Working now, Recently done), the right rail (Streams, People), the quiet state and which blocks draw. Every
// decision is here, where CI can test it; the view only draws what comes back. Nothing is computed that the daemon did not send:
// counts are counts of what is listed, a chip is shown only when it can be read from the daemon's Streams.

// MARK: Header

/// "1 needs you · 2 working · 4 done this week": parts with a zero count are left out.
public struct PondSummaryLine: Sendable, Equatable {
    public struct Part: Sendable, Equatable {
        public var count: Int
        public var label: String
    }

    public var parts: [Part]
    public var isEmpty: Bool { parts.isEmpty }
    /// One string for VoiceOver and tests; the view draws the parts so the numbers can be heavier.
    public var text: String { parts.map { "\($0.count) \($0.label)" }.joined(separator: " \u{00B7} ") }

    public static func make(needsYou: Int, working: Int, doneThisWeek: Int) -> PondSummaryLine {
        var parts: [Part] = []
        if needsYou > 0 { parts.append(Part(count: needsYou, label: needsYou == 1 ? "needs you" : "need you")) }
        if working > 0 { parts.append(Part(count: working, label: "working")) }
        if doneThisWeek > 0 { parts.append(Part(count: doneThisWeek, label: "done this week")) }
        return PondSummaryLine(parts: parts)
    }
}

/// The one yellow button on the page. Start a duck is primary only while no Needs you card is showing; with one, the card's own
/// Answer takes the yellow and Start a duck steps back to secondary.
public enum PondStartEmphasis: Sendable, Equatable {
    case primary, secondary
    public static func of(needsYouShowing: Bool) -> PondStartEmphasis { needsYouShowing ? .secondary : .primary }
}

// MARK: Streams a Duck is in

/// The Stream chip beside a Duck: its Stream's name, only when the Duck is in exactly one of the daemon's Streams. A Duck in
/// several (or none) gets no chip: nothing is guessed.
public enum PondDuckStream {
    public static func chip(duckId: String?, streams: [PondStream]) -> String? {
        guard let duckId else { return nil }
        let mine = streams.filter { $0.ducks.contains(duckId) }
        guard mine.count == 1, let only = SidebarStreams.rows(mine).first else { return nil }
        return only.title
    }
}

// MARK: Working now

public struct PondWorkingRow: Sendable, Equatable, Identifiable {
    /// The Dashboard row's id (`PondChatRow.id`): what a click opens.
    public var id: String
    public var duckName: String
    /// The chat's title, when it is not just the Duck's name.
    public var chatTitle: String?
    /// What it is doing now: the Room thread's `workingOn`, else the host's own status line; nil when neither is known.
    public var step: String?
    public var streamChip: String?
    /// The current turn's start; nil when the host did not send it (no elapsed time is invented).
    public var startedAt: Date?
    public var colourSeed: String

    public func elapsed(now: Date = Date()) -> String? { startedAt.map { RelativeAge.short($0, now: now) }.flatMap { $0.isEmpty ? nil : $0 } }
}

public enum PondWorkingNow {
    /// The open Ducks that work, in the order given (the Ducks list's: most recent first). Working is the host's word
    /// (`PondDuckSections.isWorking`); this adds the words around it.
    public static func build(rows: [PondChatRow], threads: [RoomThread], roster: [PondDuck], streams: [PondStream]) -> [PondWorkingRow] {
        let known = Dictionary(roster.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return rows.filter(PondDuckSections.isWorking).map { r in
            let thread = r.local.flatMap { k in threads.first { $0.sessionId == PondOpenResolver.hostId(of: k) } }
            let name = r.heading ?? r.title
            let step = thread?.workingOn ?? r.statusLine
            return PondWorkingRow(
                id: r.id, duckName: name, chatTitle: name == r.title ? nil : r.title, step: step,
                streamChip: PondDuckStream.chip(duckId: r.duckId, streams: streams),
                startedAt: thread?.turnStartedAt.map { Date(timeIntervalSince1970: Double($0) / 1000) },
                colourSeed: r.duckId.flatMap { known[$0]?.colourSeed } ?? r.duckId ?? r.local?.stringValue ?? r.id)
        }
    }
}

// MARK: Recently done

public struct PondDoneRow: Sendable, Equatable, Identifiable {
    public var id: String
    public var headline: String
    public var who: String
    public var colourSeed: String
    public var at: Date
    /// The long write-up behind Details; nil opens the post in the Room instead of expanding.
    public var details: String?
    /// The Stream the post was written from (its `streamId`, named from the daemon's Streams, else its `branch`); with none
    /// recorded, the Duck's one Stream now (`PondDuckStream`). Never a branch the daemon did not send.
    public var streamChip: String?
    /// "PR #123" when the post recorded a pull request number.
    public var prChip: String?

    public func when(now: Date = Date()) -> String { RelativeAge.short(at, now: now) }
}

public enum PondRecentlyDone {
    public static let limit = 5
    public static let week: TimeInterval = 7 * 86_400

    private static func done(_ posts: [RoomPost]) -> [RoomPost] {
        posts.filter { $0.level == .room && $0.kind == .done && !$0.deleted }
    }

    private static func headline(_ p: RoomPost) -> String {
        if let h = p.card?.headline, !h.isEmpty { return h }
        return p.text.split(whereSeparator: \.isNewline).first.map(String.init)?.trimmingCharacters(in: .whitespaces) ?? ""
    }

    /// The Stream chip from what the post recorded: the Stream's name when the daemon still lists it, else the recorded branch
    /// ("main" reads "Main"); nil when the post recorded neither.
    static func recorded(_ p: RoomPost, streams: [PondStream]) -> String? {
        if let id = p.streamId, let s = streams.first(where: { $0.id == id }), let row = SidebarStreams.rows([s]).first { return row.title }
        guard let branch = p.branch ?? p.streamId else { return nil }
        return branch == PondStream.mainId ? MainPlace.name : branch
    }

    /// The Room's finished-work posts, newest first, at most `limit`. Posts at the Room's level only (Duck-to-Duck traffic is not
    /// for the Dashboard); a post with nothing to say is skipped.
    public static func build(_ posts: [RoomPost], roster: [PondDuck] = [], streams: [PondStream] = [], limit: Int = PondRecentlyDone.limit) -> [PondDoneRow] {
        let known = Dictionary(roster.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let rows: [PondDoneRow] = done(posts).sorted { ($0.at, $0.seq) > ($1.at, $1.seq) }.compactMap { p in
            let line = headline(p)
            guard !line.isEmpty else { return nil }
            let duck = p.author.kind == .agent ? p.author.id : nil
            return PondDoneRow(
                id: p.id, headline: line, who: p.author.name, colourSeed: duck.flatMap { known[$0]?.colourSeed } ?? duck ?? p.author.name,
                at: Date(timeIntervalSince1970: Double(p.at) / 1000), details: p.card?.detailsText(fullBody: p.fullBody) ?? p.detail.flatMap { $0.isEmpty ? nil : $0 },
                streamChip: recorded(p, streams: streams) ?? PondDuckStream.chip(duckId: duck, streams: streams),
                prChip: p.pr.map { "PR #\($0)" })
        }
        return Array(rows.prefix(limit))
    }

    /// "N done this week": Room-level finished posts in the last seven days.
    public static func countThisWeek(_ posts: [RoomPost], now: Date = Date()) -> Int {
        done(posts).filter { !headline($0).isEmpty && now.timeIntervalSince(Date(timeIntervalSince1970: Double($0.at) / 1000)) <= week }.count
    }
}

// MARK: Streams rail

public struct PondStreamRailRow: Sendable, Equatable, Identifiable {
    public var id: String
    public var title: String
    public var isMain: Bool
    /// The branch, shown quietly beside the name when it is not the name.
    public var branch: String?
    public var added: Int
    public var removed: Int
    public var avatars: [StreamAvatar]
    public var moreAvatars: Int
    public var lastActiveAt: Date?
    /// The daemon's per-Stream facts (`PondStream`): commits ahead of origin's default branch (nil until read), the branch's
    /// pull request and the files with uncommitted changes. The one source: nothing here is guessed.
    public var aheadOfBase: Int?
    public var pr: StreamPullRequest?
    public var dirtyFiles: Int
    /// A working copy only Git knows about has no chats to list and cannot start a Duck from here.
    public var isClickable: Bool

    public var hasChanges: Bool { added > 0 || removed > 0 }

    /// The row's second line from what is known: "↑4 ahead of main", "PR #123 open · checks passing", "7 files", then the change
    /// counts, then (with nothing else to say) when it was last active. Never a claim the daemon did not make.
    /// "PR #123 open \u{00B7} checks passing"; a merged or closed PR says no more about its checks.
    public static func prWords(_ pr: StreamPullRequest) -> String {
        var words = "PR #\(pr.number) \(pr.state.rawValue)"
        if pr.state == .open, pr.checks != .none { words += " \u{00B7} checks \(pr.checks.rawValue)" }
        return words
    }

    public func detailParts(now: Date = Date()) -> [String] {
        var parts: [String] = []
        if let a = aheadOfBase, a > 0 { parts.append("\u{2191}\(a) ahead of main") }
        if let pr { parts.append(Self.prWords(pr)) }
        if dirtyFiles > 0 { parts.append("\(dirtyFiles) \(dirtyFiles == 1 ? "file" : "files") uncommitted") }
        if hasChanges { parts.append("+\(DiffStatFormat.abbreviate(added)) \u{2212}\(DiffStatFormat.abbreviate(removed))") }
        if parts.isEmpty { let age = RelativeAge.short(lastActiveAt, now: now); if !age.isEmpty { parts.append(age == "now" ? "Active now" : "Active \(age) ago") } }
        return parts
    }
}

public enum PondStreamsRail {
    public static let avatarCap = 3

    /// The daemon's Streams in the daemon's order (Main first, then newest activity).
    public static func rows(_ streams: [PondStream], roster: [PondDuck]) -> [PondStreamRailRow] {
        let wire = Dictionary(streams.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        return SidebarStreams.rows(streams, ducks: roster).map { r in
            let branch = r.branch.trimmingCharacters(in: .whitespaces)
            return PondStreamRailRow(
                id: r.id, title: r.title, isMain: r.isMain, branch: branch.isEmpty || branch == r.title ? nil : branch,
                added: r.added, removed: r.removed, avatars: Array(r.avatars.prefix(avatarCap)), moreAvatars: max(r.avatars.count - avatarCap, 0),
                lastActiveAt: wire[r.id]?.lastActiveAt, aheadOfBase: wire[r.id]?.aheadOfBase, pr: wire[r.id]?.pr,
                dirtyFiles: wire[r.id]?.dirtyFiles ?? 0, isClickable: StreamClick.isClickable(r))
        }
    }
}

/// The quiet row at the end of the Streams rail: "3 merged leftovers \u{00B7} Clean up". Only while the daemon counts any
/// (`PondStream.landedLeftovers`, which rides on Main's entry); the removal itself is the daemon's.
public struct StreamLeftovers: Sendable, Equatable {
    public var count: Int
    public var line: String { "\(count) merged \(count == 1 ? "leftover" : "leftovers")" }
    public static let button = "Clean up"
    public var confirmTitle: String { "Remove \(count) merged \(count == 1 ? "copy" : "copies")?" }
    public static let confirmMessage = "Only clean copies with no chat are removed; their work is already on origin/main."
    public static let confirmButton = "Remove"

    public static func of(_ streams: [PondStream]) -> StreamLeftovers? {
        let n = streams.reduce(0) { $0 + $1.landedLeftovers }
        return n > 0 ? StreamLeftovers(count: n) : nil
    }
}

/// What `POST /native/ponds/<id>/streams/clean-landed` answered: the branches removed and the ones left, each with why.
public struct StreamCleanResult: Sendable, Equatable, Decodable {
    public struct Skipped: Sendable, Equatable, Decodable {
        public var branch: String
        public var reason: String
        public init(branch: String, reason: String) { self.branch = branch; self.reason = reason }
    }
    public var removed: [String]
    public var skipped: [Skipped]
    public init(removed: [String] = [], skipped: [Skipped] = []) { self.removed = removed; self.skipped = skipped }

    enum CodingKeys: String, CodingKey { case removed, skipped }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        removed = (c.lenient([Failable<String>].self, .removed) ?? []).compactMap(\.value)
        skipped = (c.lenient([Failable<Skipped>].self, .skipped) ?? []).compactMap(\.value)
    }

    /// One short line, then each skipped copy and why: "Removed 2 merged copies." / "Nothing was removed." plus "feat-x: a chat is running in it".
    public var lines: [String] {
        var out: [String] = []
        if removed.isEmpty { out.append(skipped.isEmpty ? "Nothing to remove." : "Nothing was removed.") }
        else { out.append("Removed \(removed.count) merged \(removed.count == 1 ? "copy" : "copies").") }
        for s in skipped { out.append("\(s.branch): \(s.reason)") }
        return out
    }
    public var text: String { lines.joined(separator: "\n") }
}

// MARK: People rail

public struct PondPeopleRailRow: Sendable, Equatable, Identifiable {
    public var id: String
    public var name: String
    public var you: Bool
    /// "Owner", "Member"; nil before the People route answers.
    public var role: String?
    public var online: Bool
    /// "Active now" or "Last active 2h ago"; nil when the daemon has no reading.
    public var presence: String?
}

public enum PondPeopleRail {
    /// The card needs at least two people; one person is already the header's avatar.
    public static func build(_ people: PondPeople?, now: Date = Date()) -> [PondPeopleRailRow] {
        guard let people, people.members.count >= 2 else { return [] }
        return (people.members.filter(\.you) + people.members.filter { !$0.you }).map { m in
            var presence: String?
            if m.connecting { presence = "Connecting\u{2026}" }
            else if m.online { presence = "Active now" }
            else if let at = m.lastSeenAt { presence = "Last active \(Words.agoLong(now.timeIntervalSince(Date(timeIntervalSince1970: Double(at) / 1000))))" }
            return PondPeopleRailRow(id: m.id, name: m.name, you: m.you, role: m.role.word, online: m.online, presence: presence)
        }
    }
}

// MARK: Quiet state

/// Nothing working, nothing waiting, nothing finished: the brand sleeping duck, one title, one line, and what can be pressed.
public struct PondQuietState: Sendable, Equatable {
    public enum Action: Sendable, Equatable { case startDuck, invite, openRoom }
    public var title: String
    public var line: String
    public var actions: [Action]

    /// Start a duck and Invite for the Owner; Start a duck (when it is open to them) and Open the Room for everyone else.
    public static func make(pondName: String, ownsAndCanInvite: Bool, startIsOpen: Bool) -> PondQuietState {
        var actions: [Action] = startIsOpen ? [.startDuck] : []
        actions.append(ownsAndCanInvite ? .invite : .openRoom)
        let line = ownsAndCanInvite
            ? "No Duck is working and nothing waits on you. Start a Duck and it gets to work here, or invite someone to share the Pond."
            : "No Duck is working and nothing waits on you. Open the Room to say what you need."
        return PondQuietState(title: "It\u{2019}s quiet in \(pondName)", line: line, actions: actions)
    }
}

// MARK: Blocks and layout

/// Which blocks of the body draw: each only when it has something.
public struct PondDashboardBlocks: Sendable, Equatable {
    public var needsYou: Bool
    public var working: Bool
    public var done: Bool
    public var streams: Bool
    public var people: Bool
    /// The Closed Ducks fold at the foot of the feed.
    public var closed: Bool
    /// No feed at all: only the quiet state draws in its place.
    public var quiet: Bool

    public static func of(needsYou: Int, working: Int, done: Int, streams: Int, people: Int, closed: Int) -> PondDashboardBlocks {
        PondDashboardBlocks(
            needsYou: needsYou > 0, working: working > 0, done: done > 0, streams: streams > 0, people: people > 0, closed: closed > 0,
            quiet: needsYou == 0 && working == 0 && done == 0)
    }

    /// Either rail card has something, so the body has a right rail.
    public var hasRail: Bool { streams || people }
}

public enum PondDashboardLayout {
    public enum Columns: Sendable, Equatable { case one, two }

    public static let railWidth = 340.0
    public static let gap = 24.0
    /// The feed's narrowest comfortable width: two columns only while it keeps this beside the rail.
    public static let minFeed = 480.0
    /// The widest the page grows.
    public static let maxWidth = 1100.0
    public static let maxSingleWidth = 740.0

    /// Two columns (about two thirds and the 340pt rail) while there is room; one column when narrow or when there is no rail.
    public static func columns(width: Double, hasRail: Bool) -> Columns {
        hasRail && width >= minFeed + gap + railWidth ? .two : .one
    }
}
