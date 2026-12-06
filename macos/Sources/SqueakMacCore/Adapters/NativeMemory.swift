import Foundation

// A Pond's Memory as the session host sends it (spec 10, `GET/POST /native/projects/:id/memory`, `PATCH/DELETE .../:entryId`).
// Owns the decoded shapes only; the words and order live in `Ponds/MemoryList.swift`, the calls in `NativeHostClient+Memory.swift`.
// Must not decide who may edit (the daemon's `me.can` does) or parse lines.

public struct NativeMemory: Sendable, Equatable, Decodable {
    public struct Author: Sendable, Equatable, Decodable {
        public enum Kind: String, Sendable { case person, duck }
        public var kind: Kind
        public var name: String
        /// The Task a Duck was doing when it added the entry.
        public var taskTitle: String?
        /// The Pond's Duck the daemon matched this author to (its avatar and colour); nil for a person or an unknown author.
        public var duckId: String?

        public init(kind: Kind, name: String, taskTitle: String? = nil, duckId: String? = nil) {
            self.kind = kind; self.name = name; self.taskTitle = taskTitle; self.duckId = duckId
        }

        enum CodingKeys: String, CodingKey { case kind, name, taskTitle, duckId }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            // Anything but a person reads as a Duck: an entry is never dropped for a kind this Mac does not know.
            kind = c.lenient(String.self, .kind).flatMap(Kind.init(rawValue:)) ?? .duck
            name = c.lenient(String.self, .name) ?? ""
            taskTitle = c.lenient(String.self, .taskTitle)
            duckId = c.lenient(String.self, .duckId)
        }
    }

    public struct Entry: Sendable, Equatable, Decodable, Identifiable {
        public var id: String
        public var text: String
        public var by: Author
        public var createdAt: Date
        public var lastUsedAt: Date
        /// A person's entry: never dropped to make room.
        public var pinned: Bool
        /// The stream a carried-over log line ran on (the daemon reads it out of the old "[branch]" suffix).
        public var branch: String?
        /// Times a briefing gave it to a Duck; 0 when never (or from a daemon that does not count).
        public var useCount: Int
        /// The topic the daemon filed it under (`run`, `preferences`, `watch`, `people`, `other`); "other" from a daemon that does not file.
        public var topic: String
        /// Written by a Duck since this Mac last opened Memory (the daemon's marker).
        public var isNew: Bool

        public init(id: String, text: String, by: Author, createdAt: Date, lastUsedAt: Date, pinned: Bool, branch: String? = nil, useCount: Int = 0,
                    topic: String = "other", isNew: Bool = false) {
            self.id = id; self.text = text; self.by = by; self.createdAt = createdAt; self.lastUsedAt = lastUsedAt; self.pinned = pinned
            self.branch = branch; self.useCount = useCount; self.topic = topic; self.isNew = isNew
        }

        enum CodingKeys: String, CodingKey { case id, text, by, createdAt, lastUsedAt, pinned, branch, useCount, topic, isNew }
        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            text = try c.decode(String.self, forKey: .text)
            by = c.lenient(Author.self, .by) ?? Author(kind: .duck, name: "")
            let made = c.lenient(Double.self, .createdAt) ?? 0
            createdAt = Date(timeIntervalSince1970: made / 1000)
            lastUsedAt = Date(timeIntervalSince1970: (c.lenient(Double.self, .lastUsedAt) ?? made) / 1000)
            pinned = c.lenient(Bool.self, .pinned) ?? (by.kind == .person)
            branch = c.lenient(String.self, .branch)
            useCount = max(0, c.lenient(Int.self, .useCount) ?? 0)
            topic = c.lenient(String.self, .topic) ?? "other"
            isNew = c.lenient(Bool.self, .isNew) ?? false
        }
    }

    /// A topic the daemon groups entries under: its id and the words to show.
    public struct Topic: Sendable, Equatable, Decodable, Identifiable {
        public var id: String
        public var label: String
        public init(id: String, label: String) { self.id = id; self.label = label }
    }

    public var entries: [Entry]
    /// The topics in the order the daemon wants them drawn; empty from a daemon that does not group.
    public var topics: [Topic]
    /// What the host keeps: entries and characters in all.
    public var maxEntries: Int
    public var maxChars: Int

    public init(entries: [Entry] = [], maxEntries: Int = 40, maxChars: Int = 6000, topics: [Topic] = []) {
        self.entries = entries; self.maxEntries = maxEntries; self.maxChars = maxChars; self.topics = topics
    }

    enum CodingKeys: String, CodingKey { case entries, maxEntries, maxChars, topics }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        entries = c.lenient([Failable<Entry>].self, .entries)?.compactMap(\.value) ?? []
        maxEntries = c.lenient(Int.self, .maxEntries) ?? 40
        maxChars = c.lenient(Int.self, .maxChars) ?? 6000
        topics = c.lenient([Failable<Topic>].self, .topics)?.compactMap(\.value) ?? []
    }
}
