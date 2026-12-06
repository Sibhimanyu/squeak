import Foundation

/// One pin of a Pond's strip, by identity: a Duck's chat, a file, a canvas or artifact, a diff, Memory or an expanded rail tool. A pin
/// is always the person's choice ("Open as tab", or a ⌘-click: `PinRoute`); a plain click on a Duck opens its tab
/// (`DuckOpenRoute`) or opens the Stage. A Duckling is never a pin.
public struct TabItem: Codable, Hashable, Sendable {
    public enum Kind: String, Codable, Sendable { case file, artifact, diff, reviewAll, notebook, tool, task, duck }
    public var kind: Kind
    public var id: String
    /// The Stream a diff or review tab reads (ADR 0003: a Duck runs in the Pond's folder and edits in joined Streams, so its
    /// chat's folder says nothing about a Stream's files). Absent on a tab saved before Streams, or for a Duck outside any
    /// Stream: that tab reads through the Duck's chat as it always did.
    public var stream: TabStream?
    public init(_ kind: Kind, _ id: String, stream: TabStream? = nil) {
        self.kind = kind; self.id = id; self.stream = stream
    }

    /// A saved Duck pin whose id is not a chat key (a Duck tab saved before 2.44 named its Duck some other way) is not a pin: the
    /// restore drops it (`TabStore`'s lossy decode) rather than showing a Duck that cannot be found.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(Kind.self, forKey: .kind)
        let id = try c.decode(String.self, forKey: .id)
        guard kind != .duck || SessionKey(stringValue: id) != nil else {
            throw DecodingError.dataCorruptedError(forKey: .id, in: c, debugDescription: "not a chat key")
        }
        self.init(kind, id, stream: try c.decodeIfPresent(TabStream.self, forKey: .stream))
    }

    public static func file(_ id: String) -> TabItem { TabItem(.file, id) }
    /// A file in a Pond may belong to any of its Streams, or be shown from outside the Stream.
    public static func pondFile(root: String, path: String) -> TabItem { .file(ScopedTabID.make(root, path)) }
    public static func diff(session: String, path: String, stream: TabStream? = nil) -> TabItem {
        TabItem(.diff, ScopedTabID.make(session, path), stream: stream)
    }
    public static func reviewAll(session: String, stream: TabStream? = nil) -> TabItem { TabItem(.reviewAll, session, stream: stream) }
    /// A Duck's chat pinned: `id` is the chat's session key string. Drawn by `DuckTabChat` (the full chat), or its read-only mirror for a Member.
    public static func duck(session: String) -> TabItem { TabItem(.duck, session) }
    /// The chat session key a Duck pin holds.
    public var duckSession: String? { kind == .duck ? id : nil }
    public static let notebook = TabItem(.notebook, "notebook")
    /// A rail tool expanded from its popout (spec 09): one tab per tool; its selected item is `ToolPopoutState.tabPicks`, not identity.
    public static func tool(_ tool: RailTool) -> TabItem { TabItem(.tool, tool.rawValue) }
    /// A Task picked in the Tasks popout or tab (spec 09.2): only ever a selection previewed beside the list, never a tab.
    public static func task(_ id: String) -> TabItem { TabItem(.task, id) }
    /// The tool an expanded-tool tab shows.
    public var railTool: RailTool? { kind == .tool ? RailTool(rawValue: id) : nil }

    public var fileSource: (root: String, path: String)? {
        guard kind == .file else { return nil }
        return ScopedTabID.parse(id).map { ($0.scope, $0.path) }
    }

    /// The Duck's chat, the file (nil for review-all) and the Stream every reader resolves diffs, status, merge and PR by.
    public var diffSource: (session: String, path: String?, stream: TabStream?)? {
        switch kind {
        case .diff: ScopedTabID.parse(id).map { ($0.scope, $0.path, stream) }
        case .reviewAll: (id, nil, stream)
        default: nil
        }
    }

    var isPondItem: Bool {
        switch kind {
        case .file, .artifact, .diff, .reviewAll, .notebook, .tool, .duck: true
        case .task: false
        }
    }
    /// An artifact or canvas opened as a tab; `id` is `ArtifactTabID.make`.
    public static func artifact(pond: String, path: String) -> TabItem { TabItem(.artifact, ArtifactTabID.make(pond: pond, path: path)) }
    /// The tab a dragged dock item is (a file); nil for every other item, which is not in the strip.
    public static func of(_ item: DockItem?) -> TabItem? {
        if case .file(let p)? = item { return .file(p) }
        return nil
    }
}

/// A Stream by its host workspace id, with its branch for the header. What a diff or review tab carries.
public struct TabStream: Codable, Hashable, Sendable {
    public var workspaceId: String
    public var branch: String
    public init(workspaceId: String, branch: String) { self.workspaceId = workspaceId; self.branch = branch }
}

extension TabStream {
    /// The Stream a diff opened from a place that does not name one belongs to: the Duck's only Stream, else the one whose
    /// changed files include `path`, else its first. nil when the Duck is in none (it then reads through its chat).
    public static func resolve(streams: [RoomStream], changedPaths: [String: [String]], path: String?) -> TabStream? {
        guard let first = streams.first else { return nil }
        let pick = streams.count > 1
            ? (path.flatMap { p in streams.first { changedPaths[$0.workspaceId]?.contains(p) == true } } ?? first) : first
        return TabStream(workspaceId: pick.workspaceId, branch: pick.branch)
    }
}

/// How a diff or review tab's readers reach its files: through the Stream's folder when the tab carries one, else through
/// the Duck's chat (a tab saved before Streams, or a Duck outside any Stream). One decision for every reader (changes,
/// patches, git status, merge, PR), so none can fall back to the chat's folder by accident.
public enum DiffRoute: Equatable, Sendable {
    case stream(workspaceId: String)
    case chat(sessionKey: String)

    public init(session: String, stream: TabStream?) {
        if let stream, !stream.workspaceId.isEmpty { self = .stream(workspaceId: stream.workspaceId) } else { self = .chat(sessionKey: session) }
    }

    public init?(_ item: TabItem) {
        guard let source = item.diffSource else { return nil }
        self.init(session: source.session, stream: source.stream)
    }

    /// The key a read cache is kept under: distinct per Stream, so one Duck's two Streams never share a list.
    public var cacheKey: String {
        switch self {
        case .stream(let id): "stream:\(id)"
        case .chat(let key): key
        }
    }
}

/// An artifact tab's id: its pond (directory key) and the file (an absolute path, or a remote pond's wire id).
public enum ArtifactTabID {
    public static func make(pond: String, path: String) -> String { ScopedTabID.make(pond, path) }
    public static func parse(_ id: String) -> (pond: String, path: String)? {
        ScopedTabID.parse(id).map { ($0.scope, $0.path) }
    }
}

private enum ScopedTabID {
    private static let separator: Character = "\u{1F}"
    static func make(_ scope: String, _ path: String) -> String { "\(scope)\(separator)\(path)" }
    static func parse(_ id: String) -> (scope: String, path: String)? {
        guard let at = id.firstIndex(of: separator) else { return nil }
        return (String(id[..<at]), String(id[id.index(after: at)...]))
    }
}
