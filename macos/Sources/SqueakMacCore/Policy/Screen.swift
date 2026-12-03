import Foundation

/// What the person is looking at, resolved once: which Pond is on screen, what its centre shows, which top bar is drawn, and
/// which Pond the wash and the Pond workspace belong to. Every surface reads this one value and derives nothing itself
/// (2026-12-03: the bar, the switch, Esc and the wash each took the Pond from a different source, and disagreed).
/// Pure: the app builds `ScreenInputs` from live state; nothing here knows `AppModel` or a singleton.
public struct ScreenInputs: Equatable, Sendable {
    /// The selected chat, with the Pond the directory places it in.
    public struct Chat: Equatable, Sendable {
        public var key: SessionKey
        /// The Duck id the centre names the chat by.
        public var duck: String
        public var pond: String?
        /// The new layout draws this chat as a Duck (a Pond with a folder on this Mac).
        public var isDuckView: Bool
        public init(key: SessionKey, duck: String, pond: String?, isDuckView: Bool) {
            self.key = key; self.duck = duck; self.pond = pond; self.isDuckView = isDuckView
        }
    }

    /// What the app knows about the focus Pond.
    public struct PondFacts: Equatable, Sendable {
        /// The Pond has a workspace on this Mac (the new layout, a folder, not greyed).
        public var hasWorkspace: Bool
        /// The Pond has a Duck row (a native project on this Mac).
        public var hasDuckRow: Bool
        /// The Dashboard or Room the Pond last rested on.
        public var page: PondPage
        /// The Pond's selected item tab.
        public var item: TabItem?
        public init(hasWorkspace: Bool, hasDuckRow: Bool, page: PondPage = .dashboard, item: TabItem? = nil) {
            self.hasWorkspace = hasWorkspace; self.hasDuckRow = hasDuckRow; self.page = page; self.item = item
        }
    }

    /// The place under any artifact layer (`AppModel.baseLocation`).
    public var base: WorkbenchLocation
    /// An artifact is open over `base`.
    public var artifactLayer: Bool
    /// `WorkbenchFocus.pond` for `base`: the Pond the focus names.
    public var focusPond: String?
    /// The selected chat, kept while a page covers it.
    public var chat: Chat?
    public var newLayout: Bool
    /// Facts about `focusPond` (nil with no focus Pond).
    public var facts: PondFacts?

    public init(base: WorkbenchLocation, artifactLayer: Bool = false, focusPond: String? = nil, chat: Chat? = nil,
                newLayout: Bool = true, facts: PondFacts? = nil) {
        self.base = base; self.artifactLayer = artifactLayer; self.focusPond = focusPond; self.chat = chat
        self.newLayout = newLayout; self.facts = facts
    }
}

public struct Screen: Equatable, Sendable {
    public enum Shows: Equatable, Sendable {
        case pondPage(PondPage)
        case duck(String)
        case item(TabItem)
        case newDuck
        /// A chat that is not a Duck.
        case chat
        case other
    }

    public enum Bar: Equatable, Sendable { case none, pond, duck, newDuck }

    /// The Pond on screen (the focus's); nil on the Dashboard, Settings and the like.
    public var pond: String?
    public var shows: Shows
    public var bar: Bar
    /// The Pond whose workspace (strip, items, rail) is on screen: its page, a Duck, or the New duck page; nil without one.
    public var workspacePond: String?
    /// The Pond whose own page is the base: its Dashboard or Room (with or without an item over it), or the New duck page.
    public var pagePond: String?
    /// The Pond whose wash tints the columns: the screen's, else the selected chat's (Settings keeps the chat's).
    public var washPond: String?
    public var showsDuckSubheader: Bool
    /// The switch's selected page: only while a page shows.
    public var switchSelection: PondPage?
    /// The Pond's centre, the one value the switch, swipe and Esc read and write (nil when no Pond page or Duck is the base).
    public var centre: PondCentre?
    public var artifactLayer: Bool
    /// The selected chat when it sits in `pond`: the shell a bar or strip draws its Duck row around.
    public var shellChat: SessionKey?

    public static func resolve(_ i: ScreenInputs) -> Screen {
        let pond = i.focusPond
        let facts = pond == nil ? nil : i.facts
        let hasWorkspace = facts?.hasWorkspace == true
        var pagePond: String?
        var newDuck = false
        var duck: String?
        switch i.base {
        case .pondHome(let p): pagePond = p
        case .compose(.newThread, _, _): pagePond = pond; newDuck = pond != nil
        case .chat:
            // The chat is on screen only when the location itself is that chat (`PondCentre.liveDuck`).
            if let chat = i.chat, chat.isDuckView, pond != nil { duck = PondCentre.liveDuck(selected: chat.duck, location: i.base, selectedKey: chat.key) }
        default: break
        }
        var onChat = false
        if case .chat = i.base { onChat = true }
        let workspacePond = hasWorkspace && (pagePond != nil || onChat) ? (pagePond ?? pond) : nil

        var centre: PondCentre?
        if pagePond != nil || duck != nil {
            centre = PondCentre(page: facts?.page ?? .dashboard, duck: duck, item: hasWorkspace ? facts?.item : nil, newDuck: newDuck)
        }
        let shows: Shows
        if let centre { shows = Shows(centre.shows) } else if onChat { shows = .chat } else { shows = .other }

        var bar = Bar.none
        if workspacePond != nil {
            if newDuck { if i.newLayout, facts?.hasDuckRow == true { bar = .newDuck } }
            else if duck != nil { bar = .duck }
            else if pagePond != nil { bar = .pond }
        }
        var selection: PondPage?
        if case .pondPage(let p) = shows { selection = p }
        return Screen(pond: pond, shows: shows, bar: bar, workspacePond: workspacePond, pagePond: pagePond, washPond: pond ?? i.chat?.pond,
                      showsDuckSubheader: bar == .duck, switchSelection: selection, centre: centre, artifactLayer: i.artifactLayer,
                      shellChat: pond != nil && i.chat?.pond == pond ? i.chat?.key : nil)
    }

    /// Nothing selected: the Dashboard.
    public static let dashboard = Screen.resolve(ScreenInputs(base: .home))
}

extension Screen.Shows {
    init(_ s: PondCentre.Shows) {
        switch s {
        case .page(let p): self = .pondPage(p)
        case .duck(let d): self = .duck(d)
        case .item(let i): self = .item(i)
        case .newDuck: self = .newDuck
        }
    }
}
