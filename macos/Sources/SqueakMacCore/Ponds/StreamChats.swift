import Foundation

// The sidebar's fold state for Ponds and Streams, and a double-click detector. The Ducks listed under an unfolded Stream are
// `StreamDucks` (StreamDucks.swift). Must not decide membership, roll status up or draw anything.

/// The sidebar's open Ponds and open Streams, kept as newline-separated ids. A Pond with Streams starts FOLDED (so it is open
/// only when listed here); the set holds what the person opened.
public enum SidebarOpenSet {
    public static func ids(_ raw: String) -> Set<String> { Set(raw.split(separator: "\n").map(String.init)) }
    public static func raw(_ ids: Set<String>) -> String { ids.sorted().joined(separator: "\n") }
    public static func isOpen(_ id: String, in raw: String) -> Bool { ids(raw).contains(id) }
    public static func toggled(_ id: String, in raw: String) -> String {
        var set = ids(raw)
        if !set.insert(id).inserted { set.remove(id) }
        return Self.raw(set)
    }
    /// A Stream's key in the open set: Stream ids are workspace ids (and "main"), so scope them by Pond.
    public static func streamKey(project: String?, stream: String) -> String { (project ?? "") + "|" + stream }
}

/// Which fold store a Pond's chevron and its drawn children share. Every Pond in the Streams layout (a plain folder included:
/// it lists a Main row) folds through the open set, folded by default; the legacy folded set serves only the old layout and demo.
public enum SidebarFoldPlan {
    public static func usesOpenSet(streamsLayout: Bool, demo: Bool) -> Bool { streamsLayout && !demo }
}

/// Reads a double-click from timestamps, so the fold does not depend on the row surviving the first click's re-render.
public final class DoubleClickDetector: @unchecked Sendable {
    private var last: (id: String, at: TimeInterval)?
    public init() {}
    /// True when `id` was clicked within `interval` of its previous click; a double consumes the pair (a third click starts over).
    public func register(_ id: String, at time: TimeInterval, interval: TimeInterval) -> Bool {
        let isDouble = last.map { $0.id == id && time - $0.at >= 0 && time - $0.at <= interval } ?? false
        last = isDouble ? nil : (id, time)
        return isDouble
    }
}
