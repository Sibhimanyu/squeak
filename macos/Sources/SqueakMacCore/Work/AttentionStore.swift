import Foundation
import Observation

/// The one mark on a Pond row (waiting, then unread, then working, then error), as Attention decided it. The Mac draws it.
public enum PondMark: Sendable, Equatable {
    /// Decisions wait on the person (the amber triangle).
    case waiting(Int)
    /// Unread messages in the Room; `mention` when one of them @mentions the person.
    case unread(count: Int, mention: Bool)
    case working
    case error

    /// "9", "99+", "@3": the unread badge's words.
    public var badgeText: String? {
        guard case .unread(let n, let mention) = self else { return nil }
        let t = n > 99 ? "99+" : String(n)
        return mention ? "@" + t : t
    }

    /// VoiceOver and tooltip.
    public var spoken: String {
        switch self {
        case .waiting(let n): n > 1 ? "\(n) waiting on you" : "Waiting on you"
        case .unread(let n, let mention): mention ? "\(n) unread in the Room, one mentions you" : "\(n) unread in the Room"
        case .working: "Working"
        case .error: "Something failed"
        }
    }

    /// From a Pond's view; nil when Attention says there is no mark (or a word this app does not know).
    public init?(_ view: AttentionView?) {
        guard let view, let mark = view.mark else { return nil }
        switch mark {
        case .waiting: self = .waiting(max(view.needsYou, 1))
        case .unread: self = .unread(count: max(view.unread, 1), mention: view.mentions > 0)
        case .working: self = .working
        case .error: self = .error
        case .unknown: return nil
        }
    }
}

/// What the Mac knows of what the person has seen: one `AttentionView` per scope, as the daemon decided it. Filled from the Room
/// page and the unread route, and replaced by `attention` frames and by the answer to a screen report. Surfaces read ONLY this:
/// the Pond row's mark, the Room's "New" divider, the jump pill's `latestSeq` and a chat's unread dot are fields here, not counts.
///
/// Order: a view older than the one held (an earlier `latestSeq`, or the same `latestSeq` with an earlier `readUpTo`) is dropped, so
/// a page read that began before a screen report never un-reads what was read.
@MainActor @Observable
public final class AttentionStore {
    public static let shared = AttentionStore()

    public private(set) var views: [AttentionScope: AttentionView] = [:]
    /// The Room header's counts, by Pond id.
    public private(set) var headers: [String: AttentionHeader] = [:]
    /// Called when a chat is marked read by hand, so the app tells the daemon (one screen report).
    @ObservationIgnored public var onMarkRead: ((AttentionScope) -> Void)?
    /// Called when a chat is marked unread by hand: the app asks the daemon (`POST /native/attention/unread`) and hands the answer to
    /// `apply(authoritative:)`. Nothing is held here meanwhile: the daemon's view is the only state.
    @ObservationIgnored public var onMarkUnread: ((AttentionScope) -> Void)?
    /// Called after a view changed what the store holds (the app re-derives what it caches by it).
    @ObservationIgnored public var onChange: (() -> Void)?
    /// Called when a Pond's view says more mentions than the one held: the app reads the unread route for what it says.
    @ObservationIgnored public var onMention: ((String) -> Void)?
    /// The largest `unread` seen while a scope's `readUpTo` stood at each value (a few kept): the "N new" count the divider says,
    /// since the daemon moves `readUpTo` (and `unread` with it) in the same answer that fixes the divider.
    @ObservationIgnored private var peaks: [AttentionScope: [Int: Int]] = [:]

    public init() {}

    public func view(_ scope: AttentionScope) -> AttentionView? { views[scope] }
    public func pond(_ projectId: String) -> AttentionView? { views[.pond(projectId)] }
    public func thread(_ duckId: String) -> AttentionView? { views[.thread(duckId)] }
    public func header(pond projectId: String) -> AttentionHeader? { headers[projectId] }

    /// The Pond row's one mark; nil for a Pond Attention has nothing for.
    public func pondMark(projectId: String?) -> PondMark? {
        guard let projectId else { return nil }
        return PondMark(views[.pond(projectId)])
    }

    /// A chat's unread dot: the daemon's unread for its scope.
    public func isUnread(chat sessionId: String) -> Bool { (views[.chat(sessionId)]?.unread ?? 0) > 0 }

    /// "Mark as read" / "Mark as unread" on a chat row.
    public func setChat(_ sessionId: String, seen: Bool) {
        if seen { onMarkRead?(.chat(sessionId)) } else { onMarkUnread?(.chat(sessionId)) }
    }

    /// Takes one scope's view; true when the store changed.
    ///
    /// `authoritative`: the view is the daemon's own newest word (the always-on stream, or the answer to a mark-as-unread), so it replaces
    /// the one held even when it reads less. A page read that raced a report is never authoritative.
    @discardableResult
    public func apply(_ view: AttentionView, scope: AttentionScope, authoritative: Bool = false) -> Bool {
        notePeak(view, scope)
        let held = views[scope]
        if let held {
            if !authoritative {
                if view.latestSeq < held.latestSeq { return false }
                if view.latestSeq == held.latestSeq, view.readUpTo < held.readUpTo { return false }
            }
            if held == view { return false }
        }
        views[scope] = view
        if scope.kind == .pond, view.mentions > (held?.mentions ?? 0) { onMention?(scope.id) }
        onChange?()
        return true
    }

    private func notePeak(_ view: AttentionView, _ scope: AttentionScope) {
        var byRead = peaks[scope] ?? [:]
        byRead[view.readUpTo] = max(byRead[view.readUpTo] ?? 0, view.unread)
        if byRead.count > 4, let oldest = byRead.keys.min() { byRead[oldest] = nil }
        peaks[scope] = byRead
    }

    /// The scope's "New" divider: the seq it sits after, and the number it says (what was unread when it was fixed). Nil: none.
    public func divider(_ scope: AttentionScope) -> (after: Int, count: Int)? {
        guard let v = views[scope], let d = v.divider else { return nil }
        return (d, max(1, peaks[scope]?[d] ?? v.unread))
    }

    /// An `attention` frame on the always-on stream: the daemon's newest view of its scope.
    @discardableResult
    public func apply(_ frame: AttentionFrame) -> Bool { apply(frame.view, scope: frame.scope, authoritative: true) }

    /// The answer to a mark-as-unread: the views it names, replacing what is held.
    public func apply(authoritative views: [AttentionScope: AttentionView]) {
        for (scope, v) in views { apply(v, scope: scope, authoritative: true) }
    }

    /// The Room page's `attention`: the Pond's view, each open Duck's thread and the header counts.
    public func apply(page: RoomAttention, pond projectId: String) {
        if let v = page.pond { apply(v, scope: .pond(projectId)) }
        for (duckId, v) in page.threads { apply(v, scope: .thread(duckId)) }
        if let h = page.header { headers[projectId] = h }
    }

    /// `GET /native/room/unread`: every Pond's view (and header). An entry from a daemon without Attention has no `attention`: its counts are
    /// read as a view of their own (`unread`, `mentions`, markers), which gives the same row mark.
    public func apply(unread states: [RoomReadState]) {
        for s in states {
            if let h = s.header { headers[s.projectId] = h }
            if let a = s.attention { apply(a, scope: .pond(s.projectId)) }
            else {
                apply(
                    AttentionView(
                        readUpTo: s.readUpTo ?? 0, latestSeq: s.latestSeq, unread: s.unread, mentions: s.mentions,
                        mark: s.unread > 0 || s.mentions > 0 ? .unread : nil),
                    scope: .pond(s.projectId))
            }
        }
    }

    /// A thread read (`GET .../ducks/:session/thread`) carries that Duck's view.
    public func apply(thread view: AttentionView?, duckId: String) {
        if let view { apply(view, scope: .thread(duckId)) }
    }

    /// The answer to a screen report: the views of the scopes it named.
    public func apply(screen views: [AttentionScope: AttentionView]) {
        for (scope, v) in views {
            apply(v, scope: scope)
        }
    }

    public func forget(pond projectId: String) {
        views[.pond(projectId)] = nil
        headers[projectId] = nil
    }
}
