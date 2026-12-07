import Foundation

// The Stream page (a Pond-level page in the Stage, Pond / Stream): its head, the facts strip, the Ducks card and the Changes card.
// Owns the words and what is shown, read straight off the daemon's `PondStream` (phase, canCleanUp, ahead/behind, dirtyFiles, pr,
// duckList) and the host's existing changes list; must not decide a phase, count Ducks or compute a diff.

public struct StreamPagePlan: Equatable, Sendable {
    /// One cell of the facts strip.
    public struct Fact: Equatable, Sendable {
        public enum Kind: Equatable, Sendable { case branch, compare, uncommitted, pullRequest, lastActive }
        public enum Tone: Equatable, Sendable { case plain, warning }
        public var kind: Kind
        public var label: String
        public var value: String
        public var tone: Tone = .plain
    }

    public var streamId: String
    public var title: String
    public var isMain: Bool
    public var phase: StreamPhase
    /// "Active" or "Finished".
    public var badge: String
    /// Main's only: "The Pond’s own folder."
    public var subtitle: String?
    /// "New Duck in Main" or "New Duck in this Stream"; offered on a Finished Stream too.
    public var newDuckTitle: String
    public var showsOpenInFinder: Bool
    /// Only while the daemon reports a PR for the branch (never on Main).
    public var showsOpenPR: Bool
    /// Only when the daemon says so (`canCleanUp`); never on Main.
    public var showsCleanUp: Bool
    public var facts: [Fact]
    /// The PR's checks, drawn beside the PR fact; nil with no PR or no checks.
    public var checks: StreamPullRequest.Checks?
    /// A merged PR draws a neutral icon (its checks stay green).
    public var prMerged: Bool
    public var openDucks: [StreamDuckWire]
    public var closedDucks: [StreamDuckWire]

    public static let cleanUpTitle = "Clean up"
    public static let cleanUpCaption = "Removes the folder, keeps the branch"
    public static let openInFinder = "Open in Finder"
    public static let openPR = "Open PR"
    public static let openInStage = "Open in Stage"
    public static let ducksTitle = "Ducks"
    public static let changesTitle = "Changes"
    public static let noOpenDucks = "No open Ducks."
    public static let noOpenDucksHint = "Start one to keep working here."

    /// "2 open" or "none open".
    public var ducksCount: String { openDucks.isEmpty ? "none open" : "\(openDucks.count) open" }
    /// "Closed \u{00B7} 7"; nil with no closed Duck.
    public var closedTitle: String? { closedDucks.isEmpty ? nil : StreamDucks.closedTitle(closedDucks.count) }

    public init(_ s: PondStream, now: Date = Date()) {
        streamId = s.id
        isMain = s.isMain
        let named = [s.name, s.branch].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.first { !$0.isEmpty }
        title = s.isMain ? MainPlace.name : (named ?? "Stream")
        phase = s.isMain ? .active : s.phase
        badge = phase == .active ? "Active" : "Finished"
        subtitle = s.isMain ? "The Pond\u{2019}s own folder." : nil
        newDuckTitle = s.isMain ? "New Duck in Main" : "New Duck in this Stream"
        showsOpenInFinder = s.isMain || (s.path?.isEmpty == false)
        showsOpenPR = !s.isMain && s.pr != nil
        showsCleanUp = !s.isMain && s.canCleanUp
        checks = s.isMain ? nil : s.pr.flatMap { $0.checks == .none ? nil : $0.checks }
        prMerged = s.pr?.state == .merged
        openDucks = s.duckList.filter { !$0.isClosed }
        closedDucks = s.duckList.filter(\.isClosed)
        facts = [
            Fact(kind: .branch, label: "Branch", value: s.branch.isEmpty ? (s.isMain ? "main" : "\u{2014}") : s.branch),
            Fact(kind: .compare, label: s.isMain ? "Compared with origin" : "Compared with main", value: Self.compare(s)),
            Fact(kind: .uncommitted, label: "Uncommitted", value: s.dirtyFiles == 0 ? "None" : (s.dirtyFiles == 1 ? "1 file" : "\(s.dirtyFiles) files"),
                 tone: s.dirtyFiles == 0 ? .plain : .warning),
            Fact(kind: .pullRequest, label: "Pull request", value: Self.prWords(s)),
            Fact(kind: .lastActive, label: "Last active", value: s.lastActiveAt.map { Words.agoLong(max(0, now.timeIntervalSince($0))) } ?? "\u{2014}"),
        ]
    }

    /// "3 ahead \u{00B7} 12 behind main", "Up to date", "Merged into main"; "Not read yet" before the daemon's Git read.
    static func compare(_ s: PondStream) -> String {
        if !s.isMain, s.pr?.state == .merged { return "Merged into main" }
        guard let ahead = s.aheadOfBase, let behind = s.behindBase else { return "Not read yet" }
        let base = s.isMain ? "origin" : "main"
        if ahead == 0 && behind == 0 { return "Up to date" }
        var parts: [String] = []
        if ahead > 0 { parts.append("\(ahead) ahead") }
        if behind > 0 { parts.append("\(behind) behind \(base)") } else { parts[parts.count - 1] += " of \(base)" }
        return parts.joined(separator: " \u{00B7} ")
    }

    /// "#214 open", "#209 merged", "None", "None on main".
    static func prWords(_ s: PondStream) -> String {
        if s.isMain { return "None on main" }
        guard let pr = s.pr else { return "None" }
        return "#\(pr.number) \(pr.state.rawValue)"
    }

    /// "Checks running", "Checks passed", "Checks failing".
    public static func checksWords(_ c: StreamPullRequest.Checks) -> String {
        switch c {
        case .passing: "Checks passed"
        case .failing: "Checks failing"
        case .running: "Checks running"
        case .none: ""
        }
    }

    /// A closed Duck's corner: "1d".
    public static func age(_ duck: StreamDuckWire, now: Date = Date()) -> String {
        RelativeAge.short(duck.lastActiveAt.map { Date(timeIntervalSince1970: Double($0) / 1000) }, now: now)
    }
}

/// The Changes card: the Stream's group in the host's existing changes list (`GET /native/projects/<id>/changes`), picked by
/// Stream; nothing is computed here but the words.
public struct StreamPageChanges: Equatable, Sendable {
    public static let shownFiles = 5
    public var fileCount: Int
    public var added: Int
    public var removed: Int
    public var files: [HostChangeFile]
    /// "and 2 more files"; nil when every file is listed.
    public var more: String?
    /// "Changed from main \u{00B7} 4 uncommitted", "Not committed yet", "Merged into main in #209".
    public var caption: String

    public var title: String { fileCount == 1 ? "1 file" : "\(fileCount) files" }

    /// The group of `stream` in `changes`: Main's uncommitted work, else the first Duck's group read on that Stream (every Duck
    /// on a Stream reads the same working copy). nil when the host has no group for it (nothing changed, or not read yet).
    public static func group(of stream: PondStream, in changes: HostPondChanges?) -> HostChangeGroup? {
        guard let changes else { return nil }
        if stream.isMain { return changes.main?.changes }
        return changes.ducks.first { $0.workspaceId == stream.id }?.changes
    }

    public init?(stream: PondStream, changes: HostPondChanges?) {
        guard let g = Self.group(of: stream, in: changes), g.fileCount > 0 else { return nil }
        fileCount = g.fileCount; added = g.added; removed = g.removed
        files = Array(g.files.prefix(Self.shownFiles))
        let rest = g.fileCount - files.count
        more = rest > 0 ? "and \(rest) more \(rest == 1 ? "file" : "files")" : nil
        if stream.isMain { caption = "Not committed yet" }
        else if let pr = stream.pr, pr.state == .merged { caption = "Merged into main in #\(pr.number)" }
        else { caption = "Changed from main" + (stream.dirtyFiles > 0 ? " \u{00B7} \(stream.dirtyFiles) uncommitted" : "") }
    }
}
