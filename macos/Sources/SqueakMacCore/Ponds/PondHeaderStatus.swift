import Foundation

// What a pond's dashboard says about its own state, decided here so the page never changes height because of it.
// The persistent fact (this Mac cannot start threads in the pond) is one fixed line with an info mark; "refreshing" is a
// small mark in a fixed slot, drawn only for a read the person started or one that is slow; nothing is a row that comes
// and goes above the cards.

/// Which reads are in flight, and since when. A background refresh (the minute's poll, the host's change stream) is
/// quiet until it has taken longer than `quietFor`; a read the person started (Try again, an action) shows at once.
public struct PondReadTracker: Sendable, Equatable {
    public struct Read: Sendable, Equatable {
        public var since: Date
        public var byPerson: Bool
    }

    /// A background read shows its mark only after this long.
    public static let quietFor: TimeInterval = 5

    public private(set) var reads: [String: Read] = [:]

    public init() {}

    public mutating func begin(_ id: String, byPerson: Bool, now: Date = Date()) {
        if var read = reads[id] {
            read.byPerson = read.byPerson || byPerson
            reads[id] = read
        } else {
            reads[id] = Read(since: now, byPerson: byPerson)
        }
    }

    public mutating func end(_ id: String) { reads[id] = nil }

    /// A read is in flight, shown or not.
    public func isReading(_ id: String) -> Bool { reads[id] != nil }

    /// A read is in flight and the person should see a mark for it.
    public func isShown(_ id: String, now: Date = Date()) -> Bool {
        guard let read = reads[id] else { return false }
        return read.byPerson || now.timeIntervalSince(read.since) > Self.quietFor
    }

    /// When a quiet read becomes visible (so a view can look again then); nil when it already shows or nothing reads.
    public func showsAt(_ id: String) -> Date? {
        guard let read = reads[id], !read.byPerson else { return nil }
        return read.since.addingTimeInterval(Self.quietFor)
    }
}

/// Never two reads of one pond at once: a request while one runs is remembered and becomes exactly one more read after it.
public struct PondReadGate: Sendable, Equatable {
    public private(set) var inFlight: Set<String> = []
    public private(set) var pending: Set<String> = []
    public init() {}

    /// True when the caller should read now; false when a read is running and this one is folded into one more after it.
    public mutating func request(_ id: String) -> Bool {
        if inFlight.contains(id) { pending.insert(id); return false }
        inFlight.insert(id)
        return true
    }

    /// True when a request arrived during the read, so the caller reads once more.
    public mutating func finish(_ id: String) -> Bool {
        if pending.remove(id) != nil { return true }
        inFlight.remove(id)
        return false
    }
}

/// The mark in the header's fixed slot.
public enum PondHeaderIndicator: Sendable, Equatable {
    case none
    /// A read the person started, or a slow one: the working mark, faded in.
    case refreshing
    /// The pond could not be reached; the sentence is the hover text.
    case problem(help: String)
    /// Nothing to show and a way to read again.
    case retry(help: String)
}

public struct PondHeaderStatus: Sendable, Equatable {
    /// One line under the pond's name; never wraps (the header's height does not depend on it).
    public var accessLine: String
    /// The sentence behind an info mark on that line (hover), when there is one.
    public var info: String?
    public var indicator: PondHeaderIndicator

    /// `access`: the line for an ordinary pond (role, people).
    /// `readShown`: `PondReadTracker.isShown` for this pond.
    public static func make(access: String, local _: Bool, freshness: PondFreshness, readShown: Bool) -> PondHeaderStatus {
        let line = access
        let indicator: PondHeaderIndicator
        switch freshness {
        case .live, .engineUpdating: indicator = .none
        case .reading, .refreshing: indicator = readShown ? .refreshing : .none
        case .couldntRead: indicator = .retry(help: freshness.line ?? "")
        case .offline, .stale: indicator = .problem(help: [freshness.line, freshness.writesDisabledReason].compactMap { $0 }.joined(separator: " "))
        }
        return PondHeaderStatus(accessLine: line, info: nil, indicator: indicator)
    }
}
