import Foundation

// A pond page as the window routes to it: the same places as `WorkbenchLocation`, minus chats, Home, Settings and Usage.

public enum PondSheet: Identifiable, Equatable, Sendable {
    case invite(pondId: String)
    case people(pondId: String)
    /// 13.4a: the small sheet a Member asks the Owner with (message optional).
    case askOwner(pondId: String)

    public var id: String {
        switch self {
        case .invite(let id): "invite:\(id)"
        case .people(let id): "people:\(id)"
        case .askOwner(let id): "ask:\(id)"
        }
    }
}

public enum PondRoute: Equatable, Sendable {
    /// A pond's home, by the project's name (a project need not be in a pond yet).
    case home(project: String)
    /// Another member's thread, or one of the pond's own, opened from home.
    case thread(project: String, pondId: String, threadId: String)
    /// A pond's settings page (DESIGN.md §8.10): saved as you change, back to the pond's home.
    case settings(project: String)
    /// Every archived thread across all ponds (the sidebar's Archived entry).
    case archived

    /// The route a location shows, if it is a pond page.
    public init?(_ location: WorkbenchLocation) {
        switch location {
        case .pondHome(let p): self = .home(project: p)
        case .pondThread(let p, let id, let t): self = .thread(project: p, pondId: id, threadId: t)
        case .pondSettings(let p): self = .settings(project: p)
        case .archived: self = .archived
        case .home, .chat, .compose, .settings, .usage, .artifact: return nil
        }
    }

    public var location: WorkbenchLocation {
        switch self {
        case .home(let p): .pondHome(pond: p)
        case .thread(let p, let id, let t): .pondThread(pond: p, pondId: id, threadId: t)
        case .settings(let p): .pondSettings(pond: p)
        case .archived: .archived
        }
    }
}
