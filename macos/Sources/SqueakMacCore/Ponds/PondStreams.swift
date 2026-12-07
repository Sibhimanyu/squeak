import Foundation

// A Pond's Streams as the daemon's `/state.pondStreams[pondId]` carries them (spec 11), and the sidebar rows drawn from
// them. This owns decoding (tolerant of missing or unknown keys) and the words a row shows; it must not group, sort,
// count or decide status: the daemon orders the list (Main first, then newest activity) and rolls the status up.

/// One Duck of a Stream as the daemon sends it (`pondStreams[..].duckList`): every Duck, open or closed, with its state.
public struct StreamDuckWire: Equatable, Sendable, Identifiable, Decodable {
    public enum State: String, Sendable { case working, needsYou = "needs_you", open, closed }
    public var id: String
    public var name: String
    public var colourSeed: String
    public var state: State
    /// The host-written line ("Working", "Needs you", "Idle 4m", "Closed 3d ago"); nil when none was sent.
    public var statusLine: String?
    public var lastActiveAt: Int64?
    public var currentSessionId: String?
    /// The Duck's current task one-liner (work-state's `now`); nil when it has none.
    public var now: String?
    /// The Task it holds; nil when none.
    public var taskId: String?

    public var isClosed: Bool { state == .closed }

    public init(id: String, name: String = "Duck", colourSeed: String? = nil, state: State = .open, statusLine: String? = nil,
                lastActiveAt: Int64? = nil, currentSessionId: String? = nil, now: String? = nil, taskId: String? = nil) {
        self.id = id; self.name = name; self.colourSeed = colourSeed ?? id; self.state = state; self.statusLine = statusLine
        self.lastActiveAt = lastActiveAt; self.currentSessionId = currentSessionId; self.now = now; self.taskId = taskId
    }

    enum CodingKeys: String, CodingKey { case id, name, colourSeed, state, statusLine, lastActiveAt, currentSessionId, now, taskId }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? "Duck"
        colourSeed = c.lenient(String.self, .colourSeed) ?? id
        // A state this app does not know is drawn as an open Duck rather than dropping the Duck from the list.
        state = c.lenient(String.self, .state).flatMap(State.init(rawValue:)) ?? .open
        statusLine = c.lenient(String.self, .statusLine)
        lastActiveAt = c.lenient(Double.self, .lastActiveAt).map { Int64($0) }
        currentSessionId = c.lenient(String.self, .currentSessionId)
        now = c.lenient(String.self, .now)
        taskId = c.lenient(String.self, .taskId)
    }
}

/// Where a Stream is in its life: Main and any Stream with open Ducks or unmerged work are active; the rest are finished.
public enum StreamPhase: String, Sendable { case active, finished }

/// Why the daemon put a Stream in its phase (`stream-lifecycle.ts`). A word this app does not know reads `.unknown`, so a newer
/// daemon never drops a Stream; nil while Git has not been read.
public enum StreamPhaseReason: String, Sendable {
    case main, openDuck = "open-duck", uncommitted, recentUnmerged = "recent-unmerged", merged, stale, noCommits = "no-commits", missing, unknown
}

public struct PondStream: Equatable, Sendable, Identifiable, Decodable {
    public static let mainId = "main"
    public var id: String
    public var name: String
    public var branch: String
    public var isMain: Bool
    /// Duck ids; a Duck in several Streams is in each.
    public var ducks: [String]
    /// EVERY Duck of the Stream as the daemon sends them, open ones first, then closed (a daemon that sends no `duckList` is read
    /// from `ducks` alone: each id an open Duck). The one list the count, the avatars and the click all draw.
    public var duckList: [StreamDuckWire]
    /// Open (working, needs you, open) and closed Ducks, counted from `duckList` itself so a count can never disagree with
    /// the list it sits beside.
    public var openDucks: Int { duckList.filter { !$0.isClosed }.count }
    public var closedDucks: Int { duckList.filter(\.isClosed).count }
    public var phase: StreamPhase
    public var phaseReason: StreamPhaseReason?
    /// The daemon's own rule: Finished, the folder exists, no running Duck and a clean tree. Only then is Clean up offered.
    public var canCleanUp: Bool
    /// Main's entry only: how many Streams are finished (what Clean up would remove folders of).
    public var finishedCount: Int
    /// The daemon's rollup of its Ducks' chats (needs you, then working, then failed, else idle).
    public var status: StatusRollup
    public var added: Int
    public var removed: Int
    /// False for a working copy only Git knows about (made outside Squeak).
    public var hasRow: Bool
    public var path: String?
    public var lastActiveAt: Date?
    /// Commits ahead of / behind origin/<default branch>, from the daemon's background Git read; nil until it has run, or from a daemon that sends none.
    public var aheadOfBase: Int?
    public var behindBase: Int?
    /// Files with uncommitted changes in the working copy; 0 until read.
    public var dirtyFiles: Int
    /// The branch's pull request when GitHub gave one; nil otherwise.
    public var pr: StreamPullRequest?
    /// Main's entry only: merged, clean, chat-free copies `POST /native/ponds/<id>/streams/clean-landed` would remove. 0 elsewhere.
    public var landedLeftovers: Int

    enum CodingKeys: String, CodingKey { case id, name, branch, main, ducks, status, added, removed, hasRow, path, lastActiveAt, aheadOfBase, behindBase, dirtyFiles, pr, landedLeftovers, duckList, phase, phaseReason, canCleanUp, finishedCount }

    public init(id: String, name: String = "", branch: String = "", isMain: Bool = false, ducks: [String] = [], status: StatusRollup = StatusRollup(state: .idle),
                added: Int = 0, removed: Int = 0, hasRow: Bool = true, path: String? = nil, lastActiveAt: Date? = nil,
                aheadOfBase: Int? = nil, behindBase: Int? = nil, dirtyFiles: Int = 0, pr: StreamPullRequest? = nil, landedLeftovers: Int = 0,
                duckList: [StreamDuckWire]? = nil, phase: StreamPhase = .active, phaseReason: StreamPhaseReason? = nil, canCleanUp: Bool = false,
                finishedCount: Int = 0) {
        self.id = id; self.name = name; self.branch = branch; self.isMain = isMain; self.ducks = ducks; self.status = status
        self.added = added; self.removed = removed; self.hasRow = hasRow; self.path = path; self.lastActiveAt = lastActiveAt
        self.aheadOfBase = aheadOfBase; self.behindBase = behindBase; self.dirtyFiles = dirtyFiles; self.pr = pr
        self.landedLeftovers = landedLeftovers
        self.duckList = duckList ?? Self.listFromIds(ducks)
        self.phase = phase; self.phaseReason = phaseReason; self.canCleanUp = canCleanUp; self.finishedCount = finishedCount
    }

    private static func listFromIds(_ ids: [String]) -> [StreamDuckWire] {
        var seen = Set<String>()
        return ids.filter { seen.insert($0).inserted }.map { StreamDuckWire(id: $0) }
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = c.lenient(String.self, .name) ?? ""
        branch = c.lenient(String.self, .branch) ?? ""
        isMain = c.lenient(Bool.self, .main) ?? (id == Self.mainId)
        ducks = (c.lenient([Failable<String>].self, .ducks) ?? []).compactMap(\.value)
        status = c.lenient(StatusRollup.self, .status) ?? StatusRollup(state: .idle)
        added = max(0, c.lenient(Int.self, .added) ?? 0)
        removed = max(0, c.lenient(Int.self, .removed) ?? 0)
        hasRow = c.lenient(Bool.self, .hasRow) ?? true
        path = c.lenient(String.self, .path)
        lastActiveAt = c.lenient(Double.self, .lastActiveAt).map { Date(timeIntervalSince1970: $0 / 1000) }
        aheadOfBase = c.lenient(Int.self, .aheadOfBase).map { max(0, $0) }
        behindBase = c.lenient(Int.self, .behindBase).map { max(0, $0) }
        dirtyFiles = max(0, c.lenient(Int.self, .dirtyFiles) ?? 0)
        pr = c.lenient(StreamPullRequest.self, .pr)
        landedLeftovers = max(0, c.lenient(Int.self, .landedLeftovers) ?? 0)
        duckList = c.lenient([Failable<StreamDuckWire>].self, .duckList).map { $0.compactMap(\.value) } ?? Self.listFromIds(ducks)
        phase = c.lenient(String.self, .phase).flatMap(StreamPhase.init(rawValue:)) ?? .active
        phaseReason = c.lenient(String.self, .phaseReason).map { StreamPhaseReason(rawValue: $0) ?? .unknown }
        canCleanUp = c.lenient(Bool.self, .canCleanUp) ?? false
        finishedCount = max(0, c.lenient(Int.self, .finishedCount) ?? 0)
    }
}

/// A Stream's pull request as the daemon reports it (`pondStreams[..].pr`). A state or checks word this app does not know
/// drops the whole value (nothing is drawn from a guess).
public struct StreamPullRequest: Equatable, Sendable, Decodable {
    public enum State: String, Sendable { case open, merged, closed }
    public enum Checks: String, Sendable { case passing, failing, running, none }
    public var number: Int
    public var state: State
    public var checks: Checks
    /// The pull request's page on GitHub, from the daemon's same cached read; nil when it sent none (or not an http(s) URL).
    public var url: URL?

    public init(number: Int, state: State, checks: Checks = .none, url: URL? = nil) {
        self.number = number; self.state = state; self.checks = checks; self.url = url
    }

    enum CodingKeys: String, CodingKey { case number, state, checks, url }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        number = try c.decode(Int.self, forKey: .number)
        guard let s = State(rawValue: try c.decode(String.self, forKey: .state)) else {
            throw DecodingError.dataCorruptedError(forKey: .state, in: c, debugDescription: "unknown pull request state")
        }
        state = s
        checks = (try? c.decode(String.self, forKey: .checks)).flatMap(Checks.init(rawValue:)) ?? .none
        url = c.lenient(String.self, .url).flatMap(URL.init(string:)).flatMap { ["http", "https"].contains($0.scheme?.lowercased() ?? "") ? $0 : nil }
    }
}

/// One open Duck's small avatar on a Stream row.
public struct StreamAvatar: Equatable, Sendable, Identifiable {
    public var id: String
    public var name: String?
    public var colourSeed: String
}

/// A row that sits in the Active list or in the folded Finished group.
public protocol StreamPhased { var phase: StreamPhase { get } }

/// One sidebar row of a Pond: everything it draws, read from the wire Stream.
public struct StreamRow: Equatable, Sendable, Identifiable, StreamPhased {
    public var id: String
    public var title: String
    public var isMain: Bool
    public var branch: String
    /// The one mark slot: waiting (needs you) wins over working; failed shows its own; idle draws nothing.
    public var mark: StreamGlyphState
    /// One per OPEN Duck of the Stream (closed Ducks have none); `moreAvatars` counts the ones past `shownAvatars`.
    public var avatars: [StreamAvatar]
    public var phase: StreamPhase
    public var added: Int
    public var removed: Int
    public var lastActiveAt: Date?
    public var hasRow: Bool
    public var path: String?
    public var status: StatusRollup

    public static let avatarCap = 3
    public var shownAvatars: [StreamAvatar] { Array(avatars.prefix(Self.avatarCap)) }
    public var moreAvatars: Int { max(avatars.count - Self.avatarCap, 0) }

    public var hasChanges: Bool { added > 0 || removed > 0 }
    /// The change counts as the row writes them ("184", "3k"); nil when nothing changed.
    public var changeWords: (added: String, removed: String)? {
        hasChanges ? (DiffStatFormat.abbreviate(added), DiffStatFormat.abbreviate(removed)) : nil
    }
    public func age(now: Date = Date()) -> String { RelativeAge.short(lastActiveAt, now: now) }
    /// VoiceOver and tooltip: "Transcript search, 1 working, +184 -32".
    public var accessibilityLabel: String {
        var words = status.label(for: title)
        if let c = changeWords { words += ", +\(c.added) \u{2212}\(c.removed)" }
        return words
    }
}

public enum SidebarStreams {
    /// The rows of one Pond in the daemon's order. Avatars are the open Ducks of the daemon's `duckList`: no roster is joined, so
    /// the count, the avatars and the click all come from the same data. A Duck in two Streams is in both rows.
    public static func rows(_ streams: [PondStream]) -> [StreamRow] {
        streams.map { s in
            let named = [s.name, s.branch].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
            return StreamRow(
                id: s.id, title: s.isMain ? MainPlace.name : (named ?? "Stream"), isMain: s.isMain, branch: s.branch, mark: mark(s.status),
                avatars: s.duckList.filter { !$0.isClosed }.map { StreamAvatar(id: $0.id, name: $0.name, colourSeed: $0.colourSeed) },
                phase: s.phase, added: s.added, removed: s.removed, lastActiveAt: s.lastActiveAt, hasRow: s.hasRow, path: s.path, status: s.status)
        }
    }

    /// The one mark slot reads the daemon's rollup, which already ranks needs you over working: the glyph moves only
    /// while a Duck of the Stream works. Idle (and unread) draw nothing.
    static func mark(_ status: StatusRollup) -> StreamGlyphState {
        switch status.state {
        case .waiting, .working, .failed: status.state
        case .idle, .unread: .idle
        }
    }
}

/// Active Streams list as they are; Finished ones fold into one group under them. Order inside each is the daemon's.
public enum StreamPhases {
    public static func split<Row: StreamPhased>(_ rows: [Row]) -> (active: [Row], finished: [Row]) {
        (rows.filter { $0.phase == .active }, rows.filter { $0.phase == .finished })
    }
}

/// The words of the folded Finished group and its Clean up.
public enum FinishedStreams {
    public static func title(_ count: Int) -> String { "Finished \u{00B7} \(count)" }
    public static let button = "Clean up"
    public static func confirmTitle(_ count: Int) -> String { "Clean up \(count) finished \(count == 1 ? "Stream" : "Streams")?" }
    public static let confirmMessage = "Removes their folders and keeps their branches."
    public static let confirmButton = "Clean up"
}
