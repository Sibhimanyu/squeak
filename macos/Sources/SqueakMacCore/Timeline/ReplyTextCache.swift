import Foundation

/// A reply's words, parsed once. A plain message (paragraphs with inline bold, italic, code and links) is drawn by SwiftUI
/// `Text` from `AttributedString`s made here and cached by message id and content: nothing is parsed while a row scrolls, and
/// no row owns an AppKit text view. A message with blocks (code fences, lists, headings, quotes, tables) stays `.rich` and is
/// drawn by the markup renderer as before.
public enum ReplyTextPlan: Equatable, Sendable {
    case paragraphs([AttributedString])
    /// Code fences, lists, headings, quotes, tables: parsed once into `ReplyBlock`s and drawn by SwiftUI as well.
    case blocks([ReplyBlock])

    /// Whether the text has only paragraphs and inline marks.
    public static func isPlain(_ text: String) -> Bool {
        for raw in text.split(separator: "\n", omittingEmptySubsequences: true) {
            let line = raw.drop(while: { $0 == " " })
            if line.hasPrefix("```") || line.hasPrefix("~~~") || line.hasPrefix("#") || line.hasPrefix(">") || line.hasPrefix("|") { return false }
            if line.hasPrefix("- ") || line.hasPrefix("* ") || line.hasPrefix("+ ") || line.hasPrefix("---") || line.hasPrefix("===") { return false }
            if let dot = line.firstIndex(of: "."), dot != line.startIndex, line[line.startIndex..<dot].allSatisfy(\.isNumber),
               line[line.index(after: dot)...].hasPrefix(" ") { return false }
            if line.hasPrefix("![") || line.contains("<") && line.contains(">") { return false }
        }
        return true
    }

    static func parse(_ text: String) -> ReplyTextPlan {
        guard isPlain(text) else { return .blocks(ReplyBlock.blocks(from: text)) }
        let paragraphs = text.components(separatedBy: "\n\n").map { $0.trimmingCharacters(in: .newlines) }.filter { !$0.isEmpty }
        var out: [AttributedString] = []
        let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        for p in paragraphs {
            guard let a = try? AttributedString(markdown: p, options: options) else { return .blocks(ReplyBlock.blocks(from: text)) }
            out.append(a)
        }
        return .paragraphs(out)
    }
}

/// The cache: by message id, replaced when the content under that id changes (the text being written keeps one id).
public final class ReplyTextCache: @unchecked Sendable {
    public static let shared = ReplyTextCache()

    private struct Entry { var hash: Int; var count: Int; var plan: ReplyTextPlan }
    private let lock = NSLock()
    private var store: [String: Entry] = [:]
    private let limit: Int
    /// How many times a text was parsed (the tests hold it: a row that scrolls back parses nothing).
    public private(set) var parses = 0

    public init(limit: Int = 4000) { self.limit = limit }

    public func plan(id: String, text: String) -> ReplyTextPlan {
        let hash = text.hashValue
        lock.lock(); defer { lock.unlock() }
        if let e = store[id], e.hash == hash, e.count == text.utf8.count { return e.plan }
        parses += 1
        let plan = ReplyTextPlan.parse(text)
        if store.count >= limit { store.removeAll(keepingCapacity: true) }
        store[id] = Entry(hash: hash, count: text.utf8.count, plan: plan)
        return plan
    }
}
