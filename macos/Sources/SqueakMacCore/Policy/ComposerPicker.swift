import Foundation

/// The composer's two pickers: `@` lists the chat's workspace files, `/` at the start lists commands.
public enum ComposerTrigger: Equatable, Sendable {
    /// `range` covers the `@` and the query, in UTF-16 offsets (what NSTextView uses).
    case mention(query: String, range: NSRange)
    case command(query: String, range: NSRange)

    public var range: NSRange {
        switch self { case .mention(_, let r), .command(_, let r): r }
    }
    public var query: String {
        switch self { case .mention(let q, _), .command(let q, _): q }
    }

    /// The trigger the caret is in, if any. `@` counts at the start or after whitespace and runs up to the caret
    /// without whitespace (so an e-mail address is never one); `/` counts only as the very first character, and
    /// only while the caret is still in that first word (a path later in the text is not a command).
    public static func detect(in text: String, caret: Int) -> ComposerTrigger? {
        let ns = text as NSString
        guard caret >= 0, caret <= ns.length else { return nil }
        var i = caret
        while i > 0 {
            let c = ns.character(at: i - 1)
            if isSpace(c) { break }
            i -= 1
        }
        guard i < caret else { return nil }
        let word = ns.substring(with: NSRange(location: i, length: caret - i))
        let range = NSRange(location: i, length: caret - i)
        if i == 0, word.hasPrefix("/") {
            return .command(query: String(word.dropFirst()), range: range)
        }
        if word.hasPrefix("@") {
            return .mention(query: String(word.dropFirst()), range: range)
        }
        return nil
    }

    private static func isSpace(_ c: unichar) -> Bool {
        c == 32 || c == 10 || c == 9 || c == 13
    }
}

/// Subsequence fuzzy matching, scored so that a match at a word or path boundary, a run of consecutive
/// letters and a short path rank first.
public enum FuzzyMatch {
    /// Nil when `query` is not a subsequence of `candidate` (case-insensitive). Higher is better.
    public static func score(_ query: String, in candidate: String) -> Int? {
        if query.isEmpty { return 0 }
        let q = Array(query.lowercased()), c = Array(candidate.lowercased())
        let original = Array(candidate)
        guard q.count <= c.count, original.count == c.count else { return nil }
        let base = c.lastIndex(of: "/").map { $0 + 1 } ?? 0
        var score = 0, qi = 0, prevMatch = -2
        for ci in 0..<c.count where qi < q.count && c[ci] == q[qi] {
            var s = 1
            if ci == prevMatch + 1 { s += 5 }
            let boundary = ci == 0 || "/-_. :".contains(c[ci - 1])
                || (original[ci].isUppercase && original[ci - 1].isLowercase)
            if boundary { s += 4 }
            if ci >= base { s += 1 }
            score += s
            prevMatch = ci
            qi += 1
        }
        guard qi == q.count else { return nil }
        // The file name matching whole beats a match scattered through folders.
        let name = String(c[base...])
        if name.hasPrefix(String(q)) { score += 12 } else if name.contains(String(q)) { score += 6 }
        return score * 4 - c.count / 8
    }

    /// The best `limit` candidates, best first; equal scores keep their input order.
    public static func rank<T>(_ query: String, _ items: [T], limit: Int, key: (T) -> String) -> [T] {
        if query.isEmpty { return Array(items.prefix(limit)) }
        var scored: [(Int, Int, T)] = []
        for (i, item) in items.enumerated() {
            if let s = score(query, in: key(item)) { scored.append((s, i, item)) }
        }
        scored.sort { $0.0 != $1.0 ? $0.0 > $1.0 : $0.1 < $1.1 }
        return scored.prefix(limit).map { $0.2 }
    }
}

public struct SlashCommand: Equatable, Sendable, Identifiable {
    public var name: String
    public var detail: String
    /// The plugin a `plugin:skill` entry comes from; empty for built-ins and the user's own.
    public var plugin: String
    public var id: String { name }
    public init(name: String, detail: String = "", plugin: String = "") { self.name = name; self.detail = detail; self.plugin = plugin }

    /// The row's secondary text: the plugin, then what the command does.
    public var secondary: String {
        plugin.isEmpty ? detail : (detail.isEmpty ? plugin : plugin + " \u{00B7} " + detail)
    }
}

/// The `/` list is the daemon's, drawn in the order it serves (built-ins first); the Mac never scans disk or reorders.
public enum SlashCommands {
    /// The served list kept in its order: a leading `/` stripped, empty or spaced names dropped, the first of a
    /// repeated name kept (rows are identified by name). Never sorts: `compact` stays first.
    public static func normalized(_ items: [SlashCommand]) -> [SlashCommand] {
        var seen = Set<String>()
        var out: [SlashCommand] = []
        for var c in items {
            while c.name.hasPrefix("/") { c.name.removeFirst() }
            guard !c.name.isEmpty, !c.name.contains(where: \.isWhitespace), seen.insert(c.name).inserted else { continue }
            out.append(c)
        }
        return out
    }

    /// The best `limit` commands for `query`, case-insensitive: a name or skill part (after the plugin's colon) that
    /// starts with it first, then a name or plugin that contains it, then the looser fuzzy matches. Within the first
    /// two tiers the served order holds, so `matt` lists every `mattpocock-skills:*` entry.
    public static func rank(_ query: String, _ items: [SlashCommand], limit: Int) -> [SlashCommand] {
        let q = query.lowercased()
        if q.isEmpty { return Array(items.prefix(limit)) }
        var scored: [(tier: Int, fuzzy: Int, index: Int, item: SlashCommand)] = []
        for (i, c) in items.enumerated() {
            let name = c.name.lowercased()
            let skill = name.split(separator: ":", omittingEmptySubsequences: false).last.map(String.init) ?? name
            if name.hasPrefix(q) || skill.hasPrefix(q) {
                scored.append((0, 0, i, c))
            } else if name.contains(q) || c.plugin.lowercased().contains(q) {
                scored.append((1, 0, i, c))
            } else if let f = FuzzyMatch.score(query, in: c.name) {
                scored.append((2, -f, i, c))
            }
        }
        scored.sort { a, b in
            if a.tier != b.tier { return a.tier < b.tier }
            if a.fuzzy != b.fuzzy { return a.fuzzy < b.fuzzy }
            return a.index < b.index
        }
        return scored.prefix(limit).map(\.item)
    }
}

/// Workspace files for `@`: `git ls-files --cached --others --exclude-standard` in the folder, cached per folder
/// for 30 s, capped at 20k entries. A folder that is not a repository (a plain-folder pond) gets a bounded walk
/// instead (`walk`: hidden folders and `node_modules` skipped, at most `walkCap` files).
public actor WorkspaceFileIndex {
    public static let shared = WorkspaceFileIndex()
    public static let cap = 20_000
    public static let ttl: TimeInterval = 30

    private var cache: [String: (at: Date, files: [String])] = [:]
    private let now: @Sendable () -> Date
    private let list: @Sendable (String) async -> [String]

    public init(now: @escaping @Sendable () -> Date = { Date() },
                list: @escaping @Sendable (String) async -> [String] = { WorkspaceFileIndex.gitList(in: $0) }) {
        self.now = now; self.list = list
    }

    public func files(in folder: String) async -> [String] {
        if let hit = cache[folder], now().timeIntervalSince(hit.at) < Self.ttl { return hit.files }
        let files = Array(await list(folder).prefix(Self.cap))
        cache[folder] = (now(), files)
        return files
    }

    /// Output lines to paths: blank lines dropped, a directory-ish or duplicate entry (a submodule listed twice by
    /// --cached and --others) skipped.
    public static func parse(_ output: String) -> [String] {
        var seen = Set<String>()
        var out: [String] = []
        for line in output.split(separator: "\n") where !line.isEmpty {
            let path = String(line)
            if seen.insert(path).inserted { out.append(path) }
            if out.count >= cap { break }
        }
        return out
    }

    /// The most files a plain folder's walk returns.
    public static let walkCap = 5_000

    /// Files under `folder` for a folder with no git: depth first in name order, hidden folders (and hidden files),
    /// `node_modules` and symlinks skipped, relative paths, never more than `cap`.
    public static func walk(in folder: String, cap: Int = walkCap) -> [String] {
        let fm = FileManager.default
        var out: [String] = []
        var visited = 0
        func visit(_ relative: String) {
            let here = relative.isEmpty ? folder : folder + "/" + relative
            guard let names = try? fm.contentsOfDirectory(atPath: here) else { return }
            for name in names.sorted() where !name.hasPrefix(".") && out.count < cap && visited < cap * 20 {
                visited += 1
                let rel = relative.isEmpty ? name : relative + "/" + name
                guard let type = (try? fm.attributesOfItem(atPath: folder + "/" + rel))?[.type] as? FileAttributeType else { continue }
                if type == .typeDirectory { if name != "node_modules" { visit(rel) } }
                else if type == .typeRegular { out.append(rel) }
            }
        }
        visit("")
        return out
    }

    public static func gitList(in folder: String) -> [String] {
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: folder, isDirectory: &isDir), isDir.boolValue else { return [] }
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        p.arguments = ["-C", folder, "ls-files", "-z", "--cached", "--others", "--exclude-standard"]
        let out = Pipe()
        p.standardOutput = out
        p.standardError = FileHandle.nullDevice
        p.standardInput = FileHandle.nullDevice
        do { try p.run() } catch { return [] }
        let data = out.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        // Not a repository (a plain-folder pond): walk the folder instead.
        guard p.terminationStatus == 0 else { return walk(in: folder) }
        return parse(String(decoding: data, as: UTF8.self).replacingOccurrences(of: "\0", with: "\n"))
    }
}
