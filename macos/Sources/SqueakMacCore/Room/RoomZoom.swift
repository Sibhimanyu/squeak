import Foundation

// Room v3, the zoom: a work card opens into its Duck's real chat in the same place, and Esc (or a pinch out) closes it back to
// the card. The chat is a layer ABOVE the Room's feed, never a row inside it: the feed stays mounted underneath and keeps its
// scroll position and row ids. Everything the window decides about it is here, pure; the views only draw and the layer only moves.

/// Where the Room's feed stands: the ids of its rows (newest last) and the row the scroll sits on, with how far into it. The Mac
/// reads this from the feed it draws and gives it to `RoomZoom` when a zoom begins; nothing here ever changes it.
public struct RoomFeedPosition: Sendable, Equatable {
    public var rowIds: [String]
    /// The row the visible top sits on; nil for an empty feed.
    public var anchorId: String?
    /// How far the anchor row is scrolled past the top edge, in points.
    public var offset: Double

    public init(rowIds: [String], anchorId: String?, offset: Double = 0) {
        self.rowIds = rowIds; self.anchorId = anchorId; self.offset = offset
    }
}

public struct RoomZoom: Sendable, Equatable {
    public enum Phase: Sendable, Equatable { case idle, zoomingIn, zoomed, zoomingOut }

    /// What a press on a card (or a Duck in the sidebar) does.
    public enum Outcome: Sendable, Equatable {
        /// The card grows into its Duck's chat.
        case zoomed
        /// There is no chat for this card on this Mac: open the Duck's chat as it always opened, and do not zoom.
        case openChat
        /// A zoom is already in flight or open: nothing changes.
        case ignored
    }

    /// What Esc does while the Room is the page.
    public enum EscapeEffect: Sendable, Equatable {
        /// Close the zoom (the card comes back).
        case zoomOut
        /// The key is taken and nothing happens (the zoom is already closing).
        case swallow
        /// No zoom: the window's own Esc rule goes on (the Room to the Dashboard).
        case passThrough
    }

    /// A zoom target is either a card or just the Duck's session.
    public enum Target: Sendable, Equatable {
        case card(String)
        case session
    }

    public private(set) var phase: Phase = .idle
    /// What the zoom opened: a work card, or a Duck's session with no card (an idle Duck). Nil while idle.
    public private(set) var target: Target?
    /// The geometry id the layer keeps for the whole zoom (a card's, or the session's); a card arriving later never changes it, so the
    /// chat is not remounted.
    public private(set) var layerId: String?
    /// The card the zoom grew out of; nil for a session target, even after a card arrives (that card has no frame to land on).
    private var anchoredCardId: String?
    /// The Duck's chat the layer shows.
    public private(set) var sessionKey: SessionKey?
    /// The feed's position when the zoom began; the Room puts nothing back unless the feed moved while the layer was up.
    public private(set) var savedAnchor: RoomFeedPosition?

    public init() {}

    /// The card the zoom is about (a Task id), while one is: nil for a session target.
    public var cardId: String? { if case .card(let id) = target { id } else { nil } }

    public var isActive: Bool { phase != .idle }
    /// The chat layer is drawn (opening, open or closing).
    public var showsLayer: Bool { phase != .idle }

    /// How the feed draws the zoomed card's row. The row keeps its place and height in every case, so the feed never shifts.
    public enum CardPresence: Sendable, Equatable {
        /// Drawn as usual.
        case shown
        /// Not drawn: an empty box of the card's height stands in while the layer is open (the layer grew out of the card).
        case placeholder
        /// Back in place but invisible while the layer shrinks onto it; it shows when the layer is gone.
        case landing
    }

    public func presence(of id: String) -> CardPresence {
        guard isActive, anchoredCardId == id else { return .shown }
        return phase == .zoomingOut ? .landing : .placeholder
    }

    /// The layer is the geometry source while it opens and stays open; while it closes the card is, and the layer follows it home.
    public var layerIsSource: Bool { phase != .zoomingOut }

    // MARK: Transitions

    /// Zooms into `cardId`'s Duck chat. With no chat key (the Duck's session is not on this Mac) nothing zooms and the caller
    /// opens the chat instead. Ignored while a zoom is on.
    @discardableResult
    public mutating func zoomIn(cardId: String, sessionKey: SessionKey?, feed: RoomFeedPosition) -> Outcome {
        zoomIn(target: .card(cardId), sessionKey: sessionKey, feed: feed)
    }

    /// Zooms into a card or a bare session. Ignored while a zoom is on.
    @discardableResult
    public mutating func zoomIn(target: Target, sessionKey: SessionKey?, feed: RoomFeedPosition) -> Outcome {
        guard phase == .idle else { return .ignored }
        guard let sessionKey else { return .openChat }
        self.target = target; self.sessionKey = sessionKey; savedAnchor = feed; phase = .zoomingIn
        switch target {
        case .card(let id): anchoredCardId = id; layerId = "zoom:" + id
        case .session: anchoredCardId = nil; layerId = "zoom:session:" + sessionKey.stringValue
        }
        return .zoomed
    }

    /// A card for the session already zoomed arrived (the Duck started work): the target becomes that card, the chat and the layer
    /// stay exactly as they are. False when nothing is zoomed on that session, or it is closing.
    @discardableResult
    public mutating func adoptCard(_ id: String, forSession key: SessionKey) -> Bool {
        guard phase == .zoomingIn || phase == .zoomed, sessionKey == key, target == .session else { return false }
        target = .card(id)
        return true
    }

    /// The opening finished.
    public mutating func settle() {
        switch phase {
        case .zoomingIn: phase = .zoomed
        case .zoomingOut: clear()
        case .idle, .zoomed: break
        }
    }

    /// Closes the zoom: back to the card. Closing while still opening reverses from where it is.
    @discardableResult
    public mutating func zoomOut() -> Bool {
        guard phase == .zoomingIn || phase == .zoomed else { return false }
        phase = .zoomingOut
        return true
    }

    /// The layer leaves with no animation (the person went elsewhere: another page, a tab opened from it).
    public mutating func dismiss() { clear() }

    private mutating func clear() { phase = .idle; target = nil; layerId = nil; anchoredCardId = nil; sessionKey = nil; savedAnchor = nil }

    // MARK: Esc and pinch

    public var escape: EscapeEffect {
        switch phase {
        case .idle: .passThrough
        case .zoomingIn, .zoomed: .zoomOut
        case .zoomingOut: .swallow
        }
    }

    /// A pinch on a card zooms in; a pinch on the open chat zooms out. Small pinches are nothing.
    public enum Pinch: Sendable, Equatable { case zoomIn, zoomOut, none }

    public static let pinchInAt = 1.15
    public static let pinchOutAt = 0.85

    public static func pinch(scale: Double, onCard: Bool) -> Pinch {
        guard scale.isFinite, scale > 0 else { return .none }
        if onCard { return scale >= pinchInAt ? .zoomIn : .none }
        return scale <= pinchOutAt ? .zoomOut : .none
    }

    // MARK: The feed underneath

    /// Where the feed should be put back to when the zoom is over: the saved anchor when the feed no longer stands on it, nil
    /// when it never moved (the usual case: the layer is above the feed and never touches it). A saved row that is gone gives nil.
    public func restore(current: RoomFeedPosition) -> RoomFeedPosition? {
        guard let saved = savedAnchor, let id = saved.anchorId, current.rowIds.contains(id) else { return nil }
        if current.anchorId == id, abs(current.offset - saved.offset) < 0.5 { return nil }
        return RoomFeedPosition(rowIds: current.rowIds, anchorId: id, offset: saved.offset)
    }
}

/// The Duck's session a card names, among the chats this Mac holds: nil when the Duck's chat is not here.
public enum RoomZoomTarget {
    public static func sessionKey(forCardSession sessionId: String, known: [(id: String, key: SessionKey)]) -> SessionKey? {
        guard !sessionId.isEmpty else { return nil }
        return known.first { $0.id == sessionId }?.key
    }
}

/// What the window knows when a Duck is clicked, wherever the click came from (sidebar, Room avatar or name, profile popover, People
/// rail, a card's Open chat). Plain values, so the decision below is pure.
public struct DuckOpenInputs: Sendable, Equatable {
    public var sessionId: String
    public var duckName: String
    /// The Duck's OWN pond key, from the directory; nil when the directory places it in no pond.
    public var duckPond: String?
    /// That pond is a native project on this Mac (false: a Member's remote pond, whose Owner's Mac holds the chats).
    public var pondIsNative: Bool
    /// The Duck's chat is held by this Mac.
    public var chatOnThisMac: Bool
    /// The Duck is Closed; zooming into it opens it.
    public var isClosed: Bool
    /// That pond's Room cards.
    public var cards: [WorkCard]
    /// The pond whose page is up, and whether that page is its Room (the Dashboard, a tab or another pond's Room are not).
    public var shownPond: String?
    public var roomShown: Bool
    /// The pond whose folder the Duck's cwd lies in, used only when the directory places the Duck in no pond; nil when none.
    public var cwdPond: String?
    /// A Member's remote pond: the Duck's id when the Pond shares its chat for reading (the card has a Duck, it is not Private); nil
    /// when there is no shared timeline.
    public var memberDuckId: String?

    public init(
        sessionId: String, duckName: String, duckPond: String?, pondIsNative: Bool, chatOnThisMac: Bool, isClosed: Bool = false,
        cards: [WorkCard] = [], shownPond: String? = nil, roomShown: Bool = false, cwdPond: String? = nil,
        memberDuckId: String? = nil
    ) {
        self.cwdPond = cwdPond
        self.memberDuckId = memberDuckId
        self.sessionId = sessionId; self.duckName = duckName; self.duckPond = duckPond; self.pondIsNative = pondIsNative
        self.chatOnThisMac = chatOnThisMac; self.isClosed = isClosed; self.cards = cards; self.shownPond = shownPond; self.roomShown = roomShown
    }
}

/// Why a Duck click cannot zoom, in the words the window shows.
public enum DuckOpenRefusal: Sendable, Equatable {
    /// The Duck's chat is not held by this Mac.
    case notOnThisMac(name: String)
    /// The Duck is in a Member's remote pond: its chat lives on the Owner's Mac.
    case ownerMacOnly(name: String)
    /// The directory places the Duck in no pond.
    case noPond(name: String)

    public var words: String {
        switch self {
        case .notOnThisMac(let name): "\(name)'s chat isn't on this Mac."
        case .ownerMacOnly(let name): "\(name)'s chat is on the Owner's Mac. Open it there."
        case .noPond(let name): "\(name) isn't in a pond."
        }
    }
}

/// Which pond a folder belongs to.
public enum DuckCwdPond {
    /// The pond whose folder holds `cwd` (the folder itself or anything under it, matched on whole path parts; the deepest folder wins).
    public static func pond(cwd: String?, roots: [(pond: String, root: String)]) -> String? {
        guard let cwd, !cwd.isEmpty else { return nil }
        func norm(_ p: String) -> String { (URL(fileURLWithPath: p).standardizedFileURL.path as NSString).standardizingPath }
        let at = norm(cwd)
        var best: (pond: String, len: Int)?
        for r in roots where !r.root.isEmpty {
            let root = norm(r.root)
            guard at == root || at.hasPrefix(root.hasSuffix("/") ? root : root + "/") else { continue }
            if best == nil || root.count > best!.len { best = (r.pond, root.count) }
        }
        return best?.pond
    }
}

/// A Duck clicked, anywhere: it always zooms into the Duck's own pond Room, never a tab. `navigate` says the window must first go to
/// that pond's Room (false when that Room is already the page); `setsOpen` says the Duck is Closed and zooming opens it.
public enum DuckOpenRoute: Sendable, Equatable {
    case zoom(pond: String, target: RoomZoom.Target, navigate: Bool, setsOpen: Bool)
    case cannot(DuckOpenRefusal)
    /// A Member's remote pond with the Duck's chat shared: its zoom reads the Owner's Duck read-only (`MemberDuckTimeline`).
    case memberReadOnly(duckId: String)

    /// What a Duck zooms onto: its current card (open work first, newest; else the latest it had), and the bare session when it
    /// holds none.
    public static func currentTarget(sessionId: String, cards: [WorkCard]) -> RoomZoom.Target {
        let mine = cards.filter { $0.duck.sessionId == sessionId }
        let open = mine.filter { !WorkCardPresentation.isSettled($0) }
        let pick = (open.isEmpty ? mine : open).max { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
        return pick.map { .card($0.id) } ?? .session
    }

    public static func decide(_ i: DuckOpenInputs) -> DuckOpenRoute {
        // A Member holds no session for it (the card's sessionId is blank): the shared timeline is the way in.
        if !i.pondIsNative, let pond = i.duckPond, !pond.isEmpty, let id = i.memberDuckId, !id.isEmpty { return .memberReadOnly(duckId: id) }
        guard !i.sessionId.isEmpty else { return .cannot(.notOnThisMac(name: i.duckName)) }
        // A Duck the directory places in no pond (no project) opens in the Room of the pond its folder belongs to, if any.
        let own = i.duckPond.flatMap { $0.isEmpty ? nil : $0 }
        guard let pond = own ?? i.cwdPond.flatMap({ $0.isEmpty ? nil : $0 }) else { return .cannot(.noPond(name: i.duckName)) }
        guard i.pondIsNative else { return .cannot(.ownerMacOnly(name: i.duckName)) }
        guard i.chatOnThisMac else { return .cannot(.notOnThisMac(name: i.duckName)) }
        let target = currentTarget(sessionId: i.sessionId, cards: i.cards)
        let there = i.roomShown && i.shownPond == pond
        return .zoom(pond: pond, target: target, navigate: !there, setsOpen: i.isClosed)
    }
}

/// What the right icon rail is about: the Pond (Room, Dashboard), one Duck's chat, or nothing. While the Room is zoomed into a card
/// the rail follows that Duck, exactly as it does on its chat tab (Changes, Files, Review, Terminal for its worktree); no rail state of
/// its own: Esc brings the Pond's rail back.
public enum RailContext: Sendable, Equatable {
    case none
    case pond
    case duck(SessionKey)

    /// `duckView`: the Duck whose chat is the page (a chat tab). `onPondPage`: a Pond's Dashboard or Room has a rail. The zoom only
    /// ever exists on the Room, so a zoomed Duck wins over the Pond.
    public static func `for`(roomZoom: RoomZoom, duckView: SessionKey?, onPondPage: Bool) -> RailContext {
        if onPondPage, roomZoom.isActive, roomZoom.phase != .zoomingOut, let key = roomZoom.sessionKey { return .duck(key) }
        if let duckView { return .duck(duckView) }
        return onPondPage ? .pond : .none
    }
}
