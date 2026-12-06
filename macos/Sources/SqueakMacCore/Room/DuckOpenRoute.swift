import Foundation

// A Duck click, decided: which Pond it belongs to, whether the click may open it here, and (DuckOpenTarget) whether it opens the
// Duck's TAB or a THREAD in the Room. Pure; the window only carries the decision out.

/// What a Duck click is, by where it came from. The Room is the chat experience (a thread); everywhere else a Duck is its tab.
public enum DuckOpenOrigin: Sendable, Equatable {
    /// A Duck's avatar or name, its work card or one of its messages, inside the Room.
    case room
    /// Reply on a Room message; `quotePostId` is the message replied to.
    case reply(quotePostId: String?)
    case dashboard, sidebar, search, notification, deepLink
    /// Anything else (a menu, a restore, a rail row): not the Room.
    case other

    /// The origin a click's log word names (`DuckOpenEntry`). A word this table does not know is `.other`: a tab.
    public static func of(_ entry: DuckOpenEntry) -> DuckOpenOrigin {
        switch entry.word {
        case "room", "roomCard", "roomAvatar", "roomName", "roomMessage", "roomProfile": return .room
        case "roomReply": return .reply(quotePostId: nil)
        case "homeCard", "homeContinue", "homeDuckling", "dashboardStreamDucks", "dashboard": return .dashboard
        case "sidebarRow", "sidebarWorkspace", "streamDucks", "stepWorkspace", "chatHistory": return .sidebar
        case "commandPalette", "search": return .search
        case "deskNeedsYou", "deskGlance", "needsYouNext", "needsYouPill", "menuBarPopup", "notification": return .notification
        case "restore", "backForward", "deepLink", "askDuck": return .deepLink
        default: return .other
        }
    }
}

/// Where a Duck click lands. Table-tested; the one routing decision (ADR 0014 amendment).
public enum DuckOpenTarget: Sendable, Equatable {
    /// The Duck's tab, with its full chat.
    case tab
    /// A thread with the Duck beside the Room; `quotePostId` is the message a Reply quotes.
    case thread(quotePostId: String?)

    public static func decide(origin: DuckOpenOrigin) -> DuckOpenTarget {
        switch origin {
        case .room: .thread(quotePostId: nil)
        case .reply(let id): .thread(quotePostId: id)
        case .dashboard, .sidebar, .search, .notification, .deepLink, .other: .tab
        }
    }
}

/// What opening a thread does first. Called from inside the Pond's Room it only sets the thread; from anywhere else (the Tasks popout or
/// page, a notification) an open Stage is closed and the Room comes forward before the thread target is set.
public enum DuckThreadEntry {
    public enum Step: Sendable, Equatable { case closeStage, showRoom, setThread }

    public static func steps(roomShownForPond: Bool, stageOpen: Bool) -> [Step] {
        if roomShownForPond && !stageOpen { return [.setThread] }
        return (stageOpen ? [.closeStage] : []) + (roomShownForPond ? [] : [.showRoom]) + [.setThread]
    }
}

/// The Duck's session a card names, among the chats this Mac holds: nil when the Duck's chat is not here.
public enum DuckSessionLookup {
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
    /// The Duck is Closed; opening it brings it back.
    public var isClosed: Bool
    /// The pond whose folder the Duck's cwd lies in, used only when the directory places the Duck in no pond; nil when none.
    public var cwdPond: String?
    /// A Member's remote pond: the Duck's id when the Pond shares its chat for reading (the card has a Duck, it is not Private); nil
    /// when there is no shared timeline.
    public var memberDuckId: String?

    public init(
        sessionId: String, duckName: String, duckPond: String?, pondIsNative: Bool, chatOnThisMac: Bool, isClosed: Bool = false,
        cwdPond: String? = nil, memberDuckId: String? = nil
    ) {
        self.cwdPond = cwdPond
        self.memberDuckId = memberDuckId
        self.sessionId = sessionId; self.duckName = duckName; self.duckPond = duckPond; self.pondIsNative = pondIsNative
        self.chatOnThisMac = chatOnThisMac; self.isClosed = isClosed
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

/// A Duck opened, anywhere: the Pond it belongs to, or why it cannot be. `setsOpen` says the Duck is Closed and opening it brings it back.
public enum DuckOpenRoute: Sendable, Equatable {
    case open(pond: String, setsOpen: Bool)
    case cannot(DuckOpenRefusal)
    /// A Member's remote pond with the Duck's chat shared: its tab reads the Owner's Duck read-only (`MemberDuckTimeline`).
    case memberReadOnly(duckId: String)

    /// The card the Stage's prompt bar names for a Duck: its current card (open work first, newest; else the latest it had), and the
    /// bare session when it holds none.
    public static func currentTarget(sessionId: String, cards: [WorkCard]) -> DuckCardTarget {
        let mine = cards.filter { $0.duck.sessionId == sessionId }
        let open = mine.filter { !WorkCardPresentation.isSettled($0) }
        let pick = (open.isEmpty ? mine : open).max { ($0.startedAt, $0.id) < ($1.startedAt, $1.id) }
        return pick.map { .card($0.id) } ?? .session
    }

    public static func decide(_ i: DuckOpenInputs) -> DuckOpenRoute {
        // A Member holds no session for it (the card's sessionId is blank): the shared timeline is the way in.
        if !i.pondIsNative, let pond = i.duckPond, !pond.isEmpty, let id = i.memberDuckId, !id.isEmpty { return .memberReadOnly(duckId: id) }
        guard !i.sessionId.isEmpty else { return .cannot(.notOnThisMac(name: i.duckName)) }
        // A Duck the directory places in no pond (no project) opens in the pond its folder belongs to, if any.
        let own = i.duckPond.flatMap { $0.isEmpty ? nil : $0 }
        guard let pond = own ?? i.cwdPond.flatMap({ $0.isEmpty ? nil : $0 }) else { return .cannot(.noPond(name: i.duckName)) }
        guard i.pondIsNative else { return .cannot(.ownerMacOnly(name: i.duckName)) }
        guard i.chatOnThisMac else { return .cannot(.notOnThisMac(name: i.duckName)) }
        return .open(pond: pond, setsOpen: i.isClosed)
    }
}

/// A Duck's card, or just its session (the Stage's prompt bar names one of them).
public enum DuckCardTarget: Sendable, Equatable {
    case card(String)
    case session
}

/// What the right icon rail is about: the Pond (Room, Dashboard), one Duck's chat, or nothing.
public enum RailContext: Sendable, Equatable {
    case none
    case pond
    case duck(SessionKey)

    /// `duckView`: the Duck whose chat is the page (a Duck tab). `onPondPage`: a Pond's Dashboard or Room has a rail.
    public static func `for`(duckView: SessionKey?, onPondPage: Bool) -> RailContext {
        if let duckView { return .duck(duckView) }
        return onPondPage ? .pond : .none
    }
}
