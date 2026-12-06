import Foundation

// The Files popout's search (DESIGN.md "Toolbar popouts"): typing keeps the TREE, narrowed to the files that match with every
// folder above them open, instead of swapping it for a flat list. Pure: the matching is `FileFilter.match`; this only builds
// the rows from what matched.

public enum FileTreeFilter {
    /// Matches shown at most: `FileFilter.match`'s own limit, so a full answer means there may be more.
    public static let cap = 200

    public struct Result: Equatable, Sendable {
        /// The narrowed tree, folders first then names, every folder open.
        public var rows: [FileRow]
        /// How many files matched in all.
        public var total: Int
        /// The best match (the one Return opens), nil when nothing matched.
        public var best: String?
        public var truncated: Bool { total >= FileTreeFilter.cap }
    }

    /// `matches` is the filter's answer, best first. Only the first `cap` are drawn.
    public static func result(matches: [String]) -> Result {
        let shown = Array(matches.prefix(cap))
        var children: [String: [FileEntry]] = [:]
        var seen: Set<String> = []
        func add(_ path: String, directory: Bool) {
            guard seen.insert(path + (directory ? "/" : "")).inserted else { return }
            children[FileTree.parent(of: path), default: []].append(FileEntry(path: path, isDirectory: directory))
        }
        var folders: Set<String> = []
        for path in shown {
            for folder in FileTree.ancestors(of: path) { add(folder, directory: true); folders.insert(folder) }
            add(path, directory: false)
        }
        let rows = FileTree.rows(children: children, expanded: folders, ignored: [], showIgnored: true)
        return Result(rows: rows, total: matches.count, best: matches.first)
    }

    /// The rows with the folders in `collapsed` closed: their contents drop out and the folder says it is closed.
    public static func collapsing(_ rows: [FileRow], collapsed: Set<String>) -> [FileRow] {
        guard !collapsed.isEmpty else { return rows }
        var out: [FileRow] = []
        for row in rows {
            if collapsed.contains(where: { row.entry.path.hasPrefix($0 + "/") }) { continue }
            var r = row
            if r.entry.isDirectory, collapsed.contains(r.entry.path) { r.expanded = false }
            out.append(r)
        }
        return out
    }

    /// The line over a narrowed tree: "12 files", "200+ files" when the filter hit its limit; nil when nothing matched.
    public static func countLine(_ r: Result) -> String? {
        guard r.total > 0 else { return nil }
        if r.truncated { return "\(cap)+ files" }
        return "\(r.total) file\(r.total == 1 ? "" : "s")"
    }
}
