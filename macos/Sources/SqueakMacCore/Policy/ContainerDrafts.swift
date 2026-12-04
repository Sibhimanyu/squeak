import Foundation

/// Unsent composer text for the places that keep it by container (a pond thread, the room, a Squeak chat's open editor):
/// in memory, and in UserDefaults so it survives a relaunch, like the broker's per-chat drafts. Cleared on send.
/// Empty text is no draft. Only the newest `capacity` drafts are kept.
@MainActor
public final class ContainerDrafts {
    /// The live store writes after a pause in typing (a keystroke used to encode every draft to JSON and write it); it also
    /// writes on quit. Tests and other users write at once.
    public static let shared = ContainerDrafts(defaults: .standard, persistDelay: .milliseconds(400), flushOnQuit: true)

    public static func pond(_ pond: String, thread: String) -> String { "pond:\(pond):\(thread)" }
    public static func room(_ id: String) -> String { "room:\(id)" }
    public static func native(_ key: String, item: String? = nil) -> String { item.map { "native:\(key):\($0)" } ?? "native:\(key)" }

    private struct Entry: Codable { var text: String; var at: Date }

    private let defaults: UserDefaults
    private let storageKey: String
    private let capacity: Int
    private var entries: [String: Entry]
    private let persistDelay: Duration?
    private var pending: Task<Void, Never>?
    /// How many times the drafts were written out: what tests count.
    public private(set) var writes = 0

    public init(defaults: UserDefaults, storageKey: String = "squeak.composerDrafts", capacity: Int = 60, persistDelay: Duration? = nil, flushOnQuit: Bool = false) {
        self.defaults = defaults
        self.persistDelay = persistDelay
        self.storageKey = storageKey
        self.capacity = max(1, capacity)
        if let data = defaults.data(forKey: storageKey), let loaded = try? JSONDecoder().decode([String: Entry].self, from: data) {
            entries = loaded
        } else {
            entries = [:]
        }
        if flushOnQuit {
            NotificationCenter.default.addObserver(forName: Notification.Name("NSApplicationWillTerminateNotification"), object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.flush() }
            }
        }
    }

    public func draft(for id: String) -> String { entries[id]?.text ?? "" }

    /// The saved draft, or `fallback` when there is none (an edit that starts from the message's own words).
    public func draft(for id: String, fallback: String) -> String { entries[id]?.text ?? fallback }

    public func set(_ text: String, for id: String) {
        if text.isEmpty { clear(id); return }
        guard entries[id]?.text != text else { return }
        entries[id] = Entry(text: text, at: Date())
        if entries.count > capacity {
            for (k, _) in entries.sorted(by: { $0.value.at < $1.value.at }).prefix(entries.count - capacity) { entries[k] = nil }
        }
        schedulePersist()
    }

    /// Writes what is waiting now (leaving the screen, quitting).
    public func flush() {
        guard pending != nil else { return }
        persist()
    }

    public func clear(_ id: String) {
        guard entries[id] != nil else { return }
        entries[id] = nil
        persist()
    }

    public var count: Int { entries.count }

    private func schedulePersist() {
        guard let persistDelay else { persist(); return }
        pending?.cancel()
        pending = Task { [weak self] in
            try? await Task.sleep(for: persistDelay)
            guard !Task.isCancelled else { return }
            self?.persist()
        }
    }

    private func persist() {
        pending?.cancel()
        pending = nil
        writes += 1
        if entries.isEmpty { defaults.removeObject(forKey: storageKey) } else if let data = try? JSONEncoder().encode(entries) { defaults.set(data, forKey: storageKey) }
    }
}
