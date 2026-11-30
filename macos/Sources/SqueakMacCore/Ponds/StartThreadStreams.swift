import Foundation

/// Which stream a pond's own thread starts in (the Start a thread sheet's picker).
public enum StartThreadStream: Equatable, Sendable {
    case new
    case existing(String)
    /// The pond's own folder (`MainPlace`): no stream is made.
    case main

    /// The `workspaceId` the host route takes; nil = a new stream, or Main (see `isMain`).
    public var workspaceId: String? {
        if case .existing(let id) = self { id } else { nil }
    }

    public var isMain: Bool { self == .main }
}

public enum StartThreadStreams {
    /// The project's streams on this Mac a thread can start in, newest activity first (a stream's newest chat, else when
    /// it was made); archived ones are gone. Ties keep the given order.
    public static func options(_ workspaces: [NativeWorkspace], projectId: String?, lastActive: [String: Date] = [:]) -> [NativeWorkspace] {
        guard let projectId else { return [] }
        func stamp(_ w: NativeWorkspace) -> Date { max(lastActive[w.id] ?? .distantPast, w.createdAt ?? .distantPast) }
        let mine = workspaces.enumerated().filter { $0.element.projectId == projectId && $0.element.state != "archived" }
        return mine.sorted { a, b in
            let (x, y) = (stamp(a.element), stamp(b.element))
            return x != y ? x > y : a.offset < b.offset
        }.map(\.element)
    }

    /// The most recently active stream, or a new one when there are none (a pond without a Main place).
    public static func defaultChoice(_ options: [NativeWorkspace]) -> StartThreadStream {
        options.first.map { .existing($0.id) } ?? .new
    }

    /// A plain folder has no streams, so the picker is hidden and the thread runs in the folder.
    public static func showsPicker(isGitFolder: Bool) -> Bool { isGitFolder }

    /// A choice that no longer exists (the stream was archived while the sheet was open) falls back to the default.
    public static func valid(_ choice: StartThreadStream, in options: [NativeWorkspace]) -> StartThreadStream {
        if case .existing(let id) = choice, !options.contains(where: { $0.id == id }) { return defaultChoice(options) }
        return choice
    }
}

/// What a pond's "Start a thread" carries into the normal New thread page: the pond, its project, the stream
/// preselected (`StartThreadStreams.defaultChoice`) and whether the thread is private to its starter.
public struct PondThreadContext: Equatable, Sendable {
    public var pondId: String
    public var pondName: String
    public var projectId: String
    public var choice: StartThreadStream
    /// False for a plain folder (no streams): the thread runs in the folder, the host decides.
    public var showsPicker: Bool
    public var isPrivate = false
    /// Ducks own their branch and no Stream was named: the Duck starts Pond-wide in the Pond's folder. The page shows no place line
    /// and sends no place (`PondStartDoor` sets it; `choice` stays `.new`).
    public var pondWide = false
    /// Set on a pond someone shared with me: the owner's name, so the thread can run on their Mac ("Runs on Sibhi's Mac"). Nil on a
    /// pond of mine.
    public var ownerMac: String?
    /// The thread runs on the owner's Mac: a signed `start` request, no stream and no model or permission choice beyond the
    /// pond's. True when the pond has nothing to run it here, or when the person picks it.
    public var runsOnOwner = false
    /// A shared pond that could run the thread here too (it has a Git remote and this Mac has the project): the place menu offers both.
    public var canRunHere = true
    /// The agent and model the daemon names for a Pond with no chat to take them from; applied only when the person has none.
    public var defaults: PondStartAnswer.Defaults?

    public init(pondId: String, pondName: String, projectId: String, choice: StartThreadStream, showsPicker: Bool) {
        self.pondId = pondId; self.pondName = pondName; self.projectId = projectId; self.choice = choice; self.showsPicker = showsPicker
    }

    /// "Shared with <pond> · everyone in the pond can see it", or the private sentence.
    public var shareLine: String { Self.shareLine(pond: pondName, isPrivate: isPrivate) }

    public static func shareLine(pond: String, isPrivate: Bool) -> String {
        isPrivate ? "Private \u{00B7} only you can see it in \(pond)" : "Shared with \(pond) \u{00B7} everyone in the pond can see it"
    }
}
