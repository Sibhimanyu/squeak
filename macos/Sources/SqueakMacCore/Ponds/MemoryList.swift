import Foundation
import Observation

// Spec 10 (slice 10.4): what the Memory popout draws and does. `MemoryListModel` orders and words the daemon's entries
// (newest first, who added each, when added and last used); `MemorySession` makes each change at once through the host
// (no Save, no Reload); `MemoryDot` is the rail button's new-entries mark. Must not parse lines, compare roles (the
// daemon's `edit-memory` verdict arrives as `canEdit`) or draw anything.

public struct MemoryListModel: Sendable, Equatable {
    public struct Row: Sendable, Equatable, Identifiable {
        public var id: String
        public var text: String
        /// "You", "Kiwi", "Upma, while doing ‘Zoom setup’".
        public var author: String
        /// "Added 2 days ago · Used 1 hour ago".
        public var when: String
        /// Edit in place and delete show only for the Owner.
        public var editable: Bool
    }

    public let rows: [Row]
    public let canEdit: Bool

    public init(_ memory: NativeMemory, canEdit: Bool, now: Date = Date()) {
        self.canEdit = canEdit
        // Newest first; the same moment keeps the daemon's order.
        let ordered = memory.entries.enumerated().sorted {
            $0.element.createdAt != $1.element.createdAt ? $0.element.createdAt > $1.element.createdAt : $0.offset < $1.offset
        }.map(\.element)
        rows = ordered.map { e in
            Row(id: e.id, text: e.text, author: Self.author(e.by), when: Self.when(e, now: now), editable: canEdit)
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

    static func author(_ by: NativeMemory.Author) -> String {
        if by.kind == .person { return "You" }
        let name = by.name.trimmingCharacters(in: .whitespaces).isEmpty ? "A Duck" : by.name
        let task = (by.taskTitle ?? "").trimmingCharacters(in: .whitespaces)
        return task.isEmpty ? name : "\(name), while doing \u{2018}\(task)\u{2019}"
    }

    static func when(_ e: NativeMemory.Entry, now: Date) -> String {
        let added = "Added \(sinceInWords(now.timeIntervalSince(e.createdAt)))"
        // The host starts `lastUsedAt` at the moment of adding: later than that means a Duck has read it.
        let used = e.lastUsedAt.timeIntervalSince(e.createdAt) > 1 ? "Used \(sinceInWords(now.timeIntervalSince(e.lastUsedAt)))" : "Not used yet"
        return "\(added) \u{00B7} \(used)"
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
