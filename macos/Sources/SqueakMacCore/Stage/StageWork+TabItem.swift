import Foundation

// The bridge to today's tabs, so the Stage can reuse the existing viewers while `TabItem` still exists. Delete this file with the
// tab infrastructure (nothing else in Stage/ refers to `TabItem`, except `StageEntry.railExpand`'s `picked` parameter).

extension StageWork {
    /// The work a tab shows; nil for a Task (never a tab).
    public init?(_ item: TabItem) {
        switch item.kind {
        case .artifact:
            guard let a = ArtifactTabID.parse(item.id) else { return nil }
            self = .artifact(pond: a.pond, path: a.path)
        case .file:
            guard let f = item.fileSource else { return nil }
            self = .file(root: f.root, path: f.path)
        case .diff, .reviewAll:
            guard let d = item.diffSource else { return nil }
            self = .changes(session: d.session, path: d.path, stream: d.stream)
        case .tool:
            guard let tool = item.railTool else { return nil }
            self = .tool(tool)
        case .notebook: self = .tool(.notebook)
        case .task, .duck: return nil
        }
    }

    /// The tab that draws this work today; nil for a tool with no tab (Tasks and People are popout-only).
    public var tabItem: TabItem? {
        switch self {
        case .artifact(let pond, let path): .artifact(pond: pond, path: path)
        case .changes(let session, let path, let stream):
            path.map { .diff(session: session, path: $0, stream: stream) } ?? .reviewAll(session: session, stream: stream)
        case .file(let root, let path): .pondFile(root: root, path: path)
        case .tool(let tool):
            switch tool {
            case .notebook: .notebook
            // Streams expands to a Stream's page (`StreamsToolPlan.expandTarget`), not a tool view.
            case .tasks, .people, .streams, .cliq: nil
            default: .tool(tool)
            }
        case .stream: nil
        }
    }
}
