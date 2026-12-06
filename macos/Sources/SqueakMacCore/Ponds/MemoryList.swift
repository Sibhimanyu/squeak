import Foundation
import Observation

// Spec 10 (slice 10.4) and the Memory redesign: what the Memory popout and page draw and do. `MemoryListModel` orders and words
// the daemon's entries (grouped under the daemon's own topics in its order, newest first inside, who wrote each, when, the
// stream, how often used; search and the Everyone / You / Ducks filter); `MemorySession` makes each change at once through the host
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
        /// The daemon's topic id for it.
        public var topic: String
        /// Written by a Duck since this Mac last looked (the blue dot).
        public var isNew: Bool
        /// How many times a Duck was given it (0 when never).
        public var useCount: Int
        /// "2d", "3h", "now": the age as the one-line row shows it.
        public var shortWhen: String
        /// What follows the age at the right of the row: the Task a Duck was finishing, else "used 3\u{00D7}", else nil.
        public var detail: String?
    }

    /// One topic's rows, in the daemon's topic order.
    public struct Section: Sendable, Equatable, Identifiable {
        public var id: String
        public var title: String
        /// Every row under the topic that the search and filter leave (the count beside the title).
        public var count: Int
        /// How many of them are new ("2 new"); 0 shows nothing.
        public var newCount: Int
        /// The rows to draw now: all of them, or none while a long "Other" is collapsed.
        public var rows: [Row]
        /// When collapsed: "8 more notes", else nil.
        public var collapsedNote: String?
        /// Whether the heading is shown (a host that sends no topics gets one plain list).
        public var showsHeader: Bool
    }

    /// The search box and the two filters. Empty is everything.
    public struct Filter: Sendable, Equatable {
        public enum Who: Sendable, Equatable, Hashable { case everyone, you, ducks, duck(String) }
        public var query = ""
        public var who: Who = .everyone
        public var branch: String?
        public init(query: String = "", who: Who = .everyone, branch: String? = nil) { self.query = query; self.who = who; self.branch = branch }
        public var isActive: Bool { !query.trimmingCharacters(in: .whitespaces).isEmpty || who != .everyone || branch != nil }
    }

    /// Every entry, newest first.
    public let rows: [Row]
    public let canEdit: Bool
    /// The daemon's topics, in its order.
    public let topics: [NativeMemory.Topic]

    /// A long "Other" is folded to one line until the person shows it.
    public static let otherFoldsAbove = 3

    /// `keepNew`: ids the person has not yet seen even though the daemon's marker has moved on (the list was opened).
    public init(_ memory: NativeMemory, canEdit: Bool, now: Date = Date(), keepNew: Set<String> = []) {
        self.canEdit = canEdit
        topics = memory.topics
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
                       branch: Self.shortBranch(e.branch), used: Self.used(e.useCount), editable: canEdit,
                       topic: e.topic, isNew: e.isNew || keepNew.contains(e.id), useCount: e.useCount,
                       shortWhen: Self.shortAge(now.timeIntervalSince(e.createdAt)),
                       detail: task.isEmpty || e.by.kind == .person ? (e.useCount > 0 ? "used \(e.useCount)\u{00D7}" : nil) : "while doing \u{2018}\(task)\u{2019}")
        }
    }

    public var isEmpty: Bool { rows.isEmpty }
    public let title = "What your Ducks remember"
    public let subtitle = "What your Ducks remember about this Pond"
    /// The line under the title: who reads it and how it is grouped.
    public func intro(pond: String) -> String {
        "Ducks read this before they start work in \(pond). Grouped by topic;" + (canEdit ? " edit any line in place." : " only the Owner can change it.")
    }
    /// "23 notes \u{00B7} 4 new since you looked" for the page's header.
    public var summary: String {
        let n = rows.count
        let fresh = rows.filter(\.isNew).count
        return "\(n) note\(n == 1 ? "" : "s")" + (fresh > 0 ? " \u{00B7} \(fresh) new since you looked" : "")
    }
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
            case .ducks: if r.author == .you { return false }
            case .duck(let name):
                guard case .duck(let n, _) = r.author, n.lowercased() == name.lowercased() else { return false }
            }
            if let b = f.branch, r.branch != b { return false }
            return q.isEmpty || r.text.lowercased().contains(q) || r.authorName.lowercased().contains(q) || (r.task?.lowercased().contains(q) ?? false)
        }
    }

    /// The three chips of the page: Everyone, You, Ducks.
    public static let chips: [Filter.Who] = [.everyone, .you, .ducks]

    /// The topic sections the search and filter leave, in the daemon's order; a topic with nothing left is not drawn.
    /// A long "Other" is folded (to "N more notes") unless `showAllOther` or a search or filter is on.
    public func sections(matching f: Filter, showAllOther: Bool = false) -> [Section] {
        let shown = rows(matching: f)
        guard !topics.isEmpty else {
            return [Section(id: "all", title: "", count: shown.count, newCount: shown.filter(\.isNew).count, rows: shown, collapsedNote: nil, showsHeader: false)]
        }
        let fallback = topics.first { $0.id == "other" }?.id ?? topics.last!.id
        let known = Set(topics.map(\.id))
        return topics.compactMap { t in
            let mine = shown.filter { ($0.topic == t.id) || (t.id == fallback && !known.contains($0.topic)) }
            guard !mine.isEmpty else { return nil }
            let folds = t.id == "other" && mine.count > Self.otherFoldsAbove && !showAllOther && !f.isActive
            return Section(id: t.id, title: t.label, count: mine.count, newCount: mine.filter(\.isNew).count,
                           rows: folds ? [] : mine, collapsedNote: folds ? "\(mine.count) more notes" : nil, showsHeader: true)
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
        switch w { case .everyone: "Everyone"; case .you: "You"; case .ducks: "Ducks"; case .duck(let n): n }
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

    /// "now", "5m", "3h", "2d", "3w", "5mo".
    static func shortAge(_ seconds: TimeInterval) -> String {
        let s = Int(max(0, seconds))
        if s < 60 { return "now" }
        if s < 3600 { return "\(s / 60)m" }
        if s < 86_400 { return "\(s / 3600)h" }
        if s < 14 * 86_400 { return "\(s / 86_400)d" }
        if s < 60 * 86_400 { return "\(s / (7 * 86_400))w" }
        return "\(s / (30 * 86_400))mo"
    }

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
    @ObservationIgnored private var undoTopic: String?
    public let canEdit: Bool
    @ObservationIgnored private let host: MemoryHost
    @ObservationIgnored private let projectId: String
    @ObservationIgnored private var markedSeen = false
    /// Entries new when this Memory was opened: they keep their blue dot while it stays open, though the daemon's marker moves.
    public private(set) var newIds: Set<String> = []

    public init(host: MemoryHost, projectId: String, canEdit: Bool) {
        self.host = host; self.projectId = projectId; self.canEdit = canEdit
    }

    public func model(now: Date = Date()) -> MemoryListModel { MemoryListModel(memory, canEdit: canEdit, now: now, keepNew: newIds) }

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
            newIds.formUnion(fresh.entries.filter(\.isNew).map(\.id))
        } catch { problem = Self.words(error, "Squeak couldn't read Memory") }
    }

    /// Adds a note; `topic` files it under that topic (the section's "Add here"), nil lets the daemon choose.
    public func add(_ text: String, topic: String? = nil) async {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard canEdit, !t.isEmpty else { return }
        await change { [self] in
            let e = if let topic { try await host.addMemoryToTopic(projectId: projectId, text: t, topic: topic) }
                    else { try await host.addMemory(projectId: projectId, text: t) }
            apply { $0.append(e) }
        }
    }

    /// "Move to...": the entry goes under another topic; its text and author stay.
    public func move(_ id: String, to topic: String) async {
        guard canEdit, let old = entries.first(where: { $0.id == id }), old.topic != topic else { return }
        await change { [self] in
            let e = try await host.moveMemory(projectId: projectId, entryId: id, topic: topic)
            apply { if let i = $0.firstIndex(where: { $0.id == id }) { $0[i] = e } }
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
            undoable = old.text; undoTopic = old.topic
        }
    }

    /// Undo of a delete: the same text is added again (as a new entry; the host keeps no trash).
    public func undoDelete() async {
        guard let text = undoable else { return }
        undoable = nil
        await add(text, topic: undoTopic)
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

// Defaults for a host that cannot file or move entries (kept out of the client's route-family file).
extension MemoryHost {
    public func addMemoryToTopic(projectId: String, text: String, topic: String) async throws -> NativeMemory.Entry {
        try await addMemory(projectId: projectId, text: text)
    }
    public func moveMemory(projectId: String, entryId: String, topic: String) async throws -> NativeMemory.Entry {
        throw NativeHostError.http(501, "This host cannot move Memory entries.")
    }
}
