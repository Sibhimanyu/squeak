import Foundation

// The Stage: one piece of work shown in full view over a Pond (an artifact, a Duck's changes, a file, an expanded rail tool).
// Everything the window decides about it is here, pure; the views only draw. See `StageState` for open, close and Esc.

/// What kind of work the Stage shows. The right toolbar's icons switch between kinds.
public enum StageKind: String, CaseIterable, Sendable, Equatable {
    case artifact, changes, file, tool

    /// The rail tool whose list stands in for this kind when the Stage has no item of it yet. `.tool` has no list of its own:
    /// the Terminal is the tool people expand most.
    public var railTool: RailTool {
        switch self {
        case .artifact: .artifacts
        case .changes: .changes
        case .file: .files
        case .tool: .terminal
        }
    }

    /// The kind a rail tool's icon switches to: Changes, Files and Artifacts have items; every other tool is itself.
    public init(railTool: RailTool) {
        switch railTool {
        case .artifacts: self = .artifact
        case .changes: self = .changes
        case .files: self = .file
        case .streams, .tasks, .notebook, .terminal, .people, .cliq: self = .tool
        }
    }
}

/// The one work the Stage shows (one at a time per Pond).
public enum StageWork: Sendable, Equatable {
    /// A canvas, image, PDF or document of a Pond; `path` is an absolute path or a remote pond's wire id.
    case artifact(pond: String, path: String)
    /// One file's diff, or every change when `path` is nil, read through the Stream when there is one.
    case changes(session: String, path: String?, stream: TabStream?)
    /// A file of a Pond, under `root` (the Pond's folder or a Stream's).
    case file(root: String, path: String)
    /// A rail tool expanded to full view.
    case tool(RailTool)
    /// A Stream's page (Pond / Stream): `project` is the Pond's native project id, `name` the breadcrumb's last part.
    case stream(project: String, id: String, name: String)

    public var kind: StageKind {
        switch self {
        case .artifact: .artifact
        case .changes: .changes
        case .file: .file
        case .tool, .stream: .tool
        }
    }

    /// Stable identity: the same work is the same id, so a view keeps its state when the same work is opened again.
    public var id: String {
        switch self {
        case .artifact(let pond, let path): "artifact:" + ArtifactTabID.make(pond: pond, path: path)
        case .changes(let session, let path, let stream):
            "changes:" + (stream.map { "stream:" + $0.workspaceId } ?? session) + "\u{1F}" + (path ?? "*")
        case .file(let root, let path): "file:" + root + "\u{1F}" + path
        case .tool(let tool): "tool:" + tool.rawValue
        case .stream(let project, let id, _): "stream:" + project + "\u{1F}" + id
        }
    }

    /// The Duck's session a changes work reads through; nil for the other kinds.
    public var session: String? {
        if case .changes(let session, _, _) = self { session } else { nil }
    }
}
