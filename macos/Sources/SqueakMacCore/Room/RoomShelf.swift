import Foundation

/// What a kind of Shelf item is called and drawn as. Icon names are Lucide ids; the view maps them.
public enum ShelfKind: String, Sendable, Equatable, CaseIterable {
    case canvas, screenshot, pr, release

    public var label: String {
        switch self {
        case .canvas: return "Canvas"
        case .screenshot: return "Screenshot"
        case .pr: return "Pull request"
        case .release: return "Release"
        }
    }

    public var iconName: String {
        switch self {
        case .canvas: return "layout-dashboard"
        case .screenshot: return "image"
        case .pr: return "git-pull-request"
        case .release: return "send"
        }
    }

    /// Pull requests and releases live on the web: they get an Open beside the card link.
    public var opensURL: Bool { self == .pr || self == .release }
}

/// One thing a Duck made, from the Room page's `shelf[]`: `{id, kind, title, url?, thumb?, cardId, at}` (`at` in epoch ms).
public struct ShelfItem: Sendable, Equatable, Identifiable, Decodable {
    public var id: String
    public var kind: ShelfKind
    public var title: String
    public var url: String?
    /// A URL or a data path the host serves.
    public var thumb: String?
    /// The Room card this came from: a click scrolls to it.
    public var cardId: String
    public var at: Double

    public init(id: String, kind: ShelfKind, title: String, url: String? = nil, thumb: String? = nil, cardId: String, at: Double) {
        self.id = id; self.kind = kind; self.title = title; self.url = url; self.thumb = thumb; self.cardId = cardId; self.at = at
    }

    private enum CodingKeys: String, CodingKey { case id, kind, title, url, thumb, cardId, at }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        let raw = try c.decode(String.self, forKey: .kind)
        guard let k = ShelfKind(rawValue: raw) else { throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "unknown kind") }
        kind = k
        title = (try? c.decode(String.self, forKey: .title)) ?? ""
        url = Self.text(c, .url)
        thumb = Self.text(c, .thumb)
        cardId = try c.decode(String.self, forKey: .cardId)
        at = (try? c.decode(Double.self, forKey: .at)) ?? 0
    }

    private static func text(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> String? {
        guard let s = try? c.decodeIfPresent(String.self, forKey: key), !s.isEmpty else { return nil }
        return s
    }

    /// The URL an Open button leads to: only for a pull request or a release that has a well-formed web one.
    public var openURL: URL? {
        guard kind.opensURL, let url, let u = URL(string: url), u.scheme == "https" || u.scheme == "http" else { return nil }
        return u
    }
}

public enum RoomShelf {
    /// Newest first (ties by id), one item per id: a repeated id keeps its newest `at` (the later one in the list on a tie).
    public static func ordered(_ items: [ShelfItem]) -> [ShelfItem] {
        var byId: [String: ShelfItem] = [:]
        for i in items where byId[i.id].map({ i.at >= $0.at }) ?? true { byId[i.id] = i }
        return byId.values.sorted { $0.at != $1.at ? $0.at > $1.at : $0.id < $1.id }
    }

    public static let emptyLine = "Nothing yet. What your Ducks make shows here."

    public static func header(_ count: Int) -> String { "Shelf \u{00B7} \(count)" }
}

/// The Room's right rail: People and Shelf. Needs you and Ducks live in the feed and the sidebar, not here.
public enum RoomRailSections {
    public enum Section: String, Sendable, Equatable, CaseIterable { case people, shelf }
    public static let sections: [Section] = [.people, .shelf]
}
