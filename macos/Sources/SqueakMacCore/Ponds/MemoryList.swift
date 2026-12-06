import Foundation
import Observation

// Spec 10 (slice 10.4): what the Memory popout draws and does. `MemoryListModel` orders and words the daemon's entries
// (newest first, who wrote each, when, the stream, how often used; search and filters); `MemorySession` makes each change at once through the host
// (no Save, no Reload); `MemoryDot` is the rail button's new-entries mark. Must not parse lines, compare roles (the
// daemon's `edit-memory` verdict arrives as `canEdit`) or draw anything.

public struct MemoryListModel: Sendable, Equatable {
    /// Who wrote an entry. `.earlier` is an old log line carried over from a Duck's own notebook, whose author was never kept.
    public enum Author: Sendable, Equatable { case you, duck(name: String, id: String?), earlier }

    public struct Row: Sendable, Equatable, Identifiable {
        public var id: String
        /// The clean sentence (the daemon has already taken the old "<date> <prompt> ->" and "[branch]" off).
        public var text: String
        public var author: Author
        /// "You", "Kiwi", "Earlier note".
        public var authorName: String
        /// The Task a Duck was finishing: "while doing ‘Zoom setup’", else nil.
        public var task: String?
        /// "2 days ago".
        public var when: String
        /// The stream it ran on, shortened ("heresay-fix"), else nil.
        public var branch: String?
        /// "used 3 times", only when a Duck has been given it.
        public var used: String?
        /// Edit in place and delete show only for the Owner.
        public var editable: Bool
    }

    /// The search box and the two filters. Empty is everything.
    public struct Filter: Sendable, Equatable {
        public enum Who: Sendable, Equatable, Hashable { case everyone, you, duck(String) }
        public var query = ""
        public var who: Who = .everyone
        public var branch: String?
        public init(query: String = "", who: Who = .everyone, branch: String? = nil) { self.query = query; self.who = who; self.branch = branch }
        public var isActive: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty || who != .everyone || branch != nil }
    }

    /// Every entry, newest first.
    public let rows: [Row]
    public let canEdit: Bool

    public init(_ memory: NativeMemory, canEdit: Bool, now: Date = Date()) {
        self.canEdit = canEdit
        // Newest first; the same moment keeps the daemon's order.
        let ordered = memory.entries.enumerated().sorted {
            $0.element.createdAt != $1.element.createdAt ? $0.element.createdAt > $1.element.createdAt : $0.offset < $1.offset
        }.map(\.element)
        rows = ordered.map { e in
            let author = Self.author(e.by)
            let task = (e.by.taskTitle ?? "").trimmingCharacters(in: .whitespaces)
            return Row(id: e.id, text: e.text, author: author, authorName: Self.name(author),
                       task: task.isEmpty || e.by.kind == .person ? nil : "while doing \u{2018}\(task)\u{2019}",
                       when: Self.sinceInWords(now.timeIntervalSince(e.createdAt)),
                       branch: Self.shortBranch(e.branch), used: Self.used(e.useCount), editable: canEdit)
        }
    }

    public var isEmpty: Bool { rows.isEmpty }
    public let subtitle = "What your Ducks remember about this Pond"
    public let addPlaceholder = "Add something your Ducks should remember"
    public var showsAdd: Bool { canEdit }

    /// The spec's words; a Member is not invited to add.
    public var emptyText: String {
        let base = "Your Ducks will note things worth remembering here, like how to run the app or what you prefer."
        return canEdit ? base + " You can add your own too." : base
    }

    /// Under the list for a Member, where an Owner would see the controls.
    public var readOnlyNote: String? { canEdit ? nil : "Only the Owner can change Memory." }

    /// What the search and filters leave, in the same order.
    public func rows(matching f: Filter) -> [Row] {
        let q = f.query.trimmingCharacters(in: .whitespaces).lowercased()
        return rows.filter { r in
            switch f.who {
            case .everyone: break
            case .you: if r.author != .you { return false }
            case .duck(let name):
                guard case .duck(let n, _) = r.author, n.lowercased() == name.lowercased() else { return false }
            }
            if let b = f.branch, r.branch != b { return false }
            return q.isEmpty || r.text.lowercased().contains(q) || r.authorName.lowercased().contains(q) || (r.task?.lowercased().contains(q) ?? false)
        }
    }

    /// "Everyone", "You" (when the Owner wrote any), then each Duck that wrote one, A to Z.
    public var whoChoices: [Filter.Who] {
        var out: [Filter.Who] = [.everyone]
        if rows.contains(where: { $0.author == .you }) { out.append(.you) }
        var names: [String] = []
        for r in rows {
            if case .duck(let n, _) = r.author, !names.contains(where: { $0.lowercased() == n.lowercased() }) { names.append(n) }
        }
        return out + names.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }.map { .duck($0) }
    }

    public static func label(_ w: Filter.Who) -> String {
        switch w { case .everyone: "Everyone"; case .you: "You"; case .duck(let n): n }
    }

    /// The streams entries ran on, A to Z; empty when none carries one (the filter is then not offered).
    public var branchChoices: [String] {
        Array(Set(rows.compactMap(\.branch))).sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }

    /// The list's words when a search or filter leaves nothing.
    public static let noMatch = "Nothing in Memory matches."

    static func author(_ by: NativeMemory.Author) -> Author {
        if by.kind == .person { return .you }
        let name = by.name.trimmingCharacters(in: .whitespaces)
        return name.isEmpty ? .earlier : .duck(name: name, id: by.duckId)
    }

    static func name(_ a: Author) -> String {
        switch a { case .you: "You"; case .duck(let n, _): n; case .earlier: "Earlier note" }
    }

    /// "owner/heresay-fix" -> "heresay-fix": the owner's prefix is noise in a chip.
    static func shortBranch(_ branch: String?) -> String? {
        guard let b = branch?.trimmingCharacters(in: .whitespaces), !b.isEmpty else { return nil }
        return b.split(separator: "/", maxSplits: 1).last.map(String.init) ?? b
    }

    static func used(_ n: Int) -> String? { n > 0 ? "used \(n) time\(n == 1 ? "" : "s")" : nil }

    /// "just now", "2 minutes ago", "1 hour ago", "yesterday", "3 days ago", "2 weeks ago", "5 months ago".
    static func sinceInWords(_ seconds: TimeInterval) -> String {
        let s = Int(max(0, seconds))
        func unit(_ n: Int, _ name: String) -> String { "\(n) \(name)\(n == 1 ? "" : "s") ago" }
        if s < 60 { return "just now" }
        if s < 3600 { return unit(s / 60, "minute") }
        if s < 86_400 { return unit(s / 3600, "hour") }
        if s < 2 * 86_400 { return "yesterday" }
        if s < 14 * 86_400 { return s < 7 * 86_400 ? unit(s / 86_400, "day") : unit(1, "week") }
        if s < 60 * 86_400 { return unit(s / (7 * 86_400), "week") }
        return unit(s / (30 * 86_400), "month")
    }
}

/// Which row the pointer is on, decided once for the whole list from the rows' frames: one pointer tracker over the list,
/// not one per row (each row only reports where it is).
public enum MemoryHover {
    /// A row's vertical extent in the list's own coordinates.
    public struct Span: Sendable, Equatable {
        public var top: Double, bottom: Double
        public init(top: Double, bottom: Double) { self.top = top; self.bottom = bottom }
    }

    /// The id whose span holds `y`; nil between rows or when the pointer left (`y` nil).
    public static func row(at y: Double?, in spans: [String: Span]) -> String? {
        guard let y else { return nil }
        return spans.first { $0.value.top <= y && y < $0.value.bottom }?.key
    }

    /// The same, for a pointer that is still while the list scrolls: `pointerY` is where the pointer is in the viewport and
    /// `scrollOffset` how far the content has moved up (0 at the top). The row under it is the one whose content-space span
    /// holds `pointerY + scrollOffset`, so it is recomputed on every scroll step, not only when the pointer moves.
    public static func row(atViewportY pointerY: Double?, scrollOffset: Double, in spans: [String: Span]) -> String? {
        guard let pointerY else { return nil }
        return row(at: pointerY + scrollOffset, in: spans)
    }
}

/// One open Memory popout (or tab): the list as the host has it, and each change made at once.
@MainActor @Observable public final class MemorySession {
    public private(set) var entries: [NativeMemory.Entry] = []
    public private(set) var memory = NativeMemory()
    public private(set) var loaded = false
    /// The host's sentence for the last refusal (full, too long), or a short note that a call failed.
    public private(set) var problem: String?
    /// The text of the entry just deleted, while Undo is offered.
    public private(set) var undoable: String?
    public let canEdit: Bool
    @ObservationIgnored private let host: MemoryHost
    @ObservationIgnored private let projectId: String
    @ObservationIgnored private var markedSeen = false

    public init(host: MemoryHost, projectId: String, canEdit: Bool) {
        self.host = host; self.projectId = projectId; self.canEdit = canEdit
    }

    public func model(now: Date = Date()) -> MemoryListModel { MemoryListModel(memory, canEdit: canEdit, now: now) }

    /// The person opened Memory: read the list, and tell the daemon so its new-entries count clears (once per open).
    public func open() async {
        await reload()
        guard loaded, !markedSeen else { return }
        markedSeen = true
        try? await host.markMemorySeen(projectId: projectId)
    }

    public func reload() async {
        do {
            let fresh = try await host.memory(projectId: projectId)
            memory = fresh; entries = fresh.entries; loaded = true
        } catch { problem = Self.words(error, "Squeak couldn't read Memory") }
    }

    public func add(_ text: String) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canEdit, !t.isEmpty else { return }
        await change { [self] in
            let e = try await host.addMemory(projectId: projectId, text: t)
            apply { $0.append(e) }
        }
    }

    public func edit(_ id: String, to text: String) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canEdit, !t.isEmpty, let old = entries.first(where: { $0.id == id }), old.text != t else { return }
        await change { [self] in
            let e = try await host.editMemory(projectId: projectId, entryId: id, text: t)
            apply { if let i = $0.firstIndex(where: { $0.id == id }) { $0[i] = e } }
        }
    }

    public func delete(_ id: String) async {
        guard canEdit, let old = entries.first(where: { $0.id == id }) else { return }
        await change { [self] in
            try await host.deleteMemory(projectId: projectId, entryId: id)
            apply { $0.removeAll { $0.id == id } }
            undoable = old.text
        }
    }

    /// Undo of a delete: the same text is added again (as a new entry; the host keeps no trash).
    public func undoDelete() async {
        guard let text = undoable else { return }
        undoable = nil
        await add(text)
    }

    public func dismissUndo() { undoable = nil }

    private func apply(_ edit: (inout [NativeMemory.Entry]) -> Void) {
        var list = entries
        edit(&list)
        entries = list
        memory.entries = list
    }

    private func change(_ run: () async throws -> Void) async {
        problem = nil
        do { try await run() } catch { problem = Self.words(error, "Squeak couldn't save that") }
    }

    private static func words(_ error: Error, _ fallback: String) -> String {
        if let e = error as? NativeHostError, !e.reason.isEmpty { return e.reason }
        return fallback
    }
}

/// The rail button's mark: Ducks added entries since this person last opened Memory (`/state.pondMemory[pond].unseen`).
public enum MemoryDot {
    public static func shows(unseen: Int?, open: Bool) -> Bool { !open && (unseen ?? 0) > 0 }
    public static func label(unseen: Int?) -> String { (unseen ?? 0) > 0 ? "Memory, new entries" : "Memory" }
}
