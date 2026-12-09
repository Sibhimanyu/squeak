import Foundation

// DESIGN.md §3.1 and §3.4, people in the Room: one tint per person, a pure function of a stable id, so the same person is the
// same colour in every session and on every surface (the avatar in the People page uses the same hue: `PondAvatars`). The hue
// never lands in the Duck's band (`PondTint.hue(for:)`). The name takes the tint at a lightness that keeps text contrast on the
// window and the card; the avatar disc takes a soft fill under `ink` initials. Mock 2026-11-30/room: name hsl(h 62% 28%, a touch darker than the mock so every hue reaches 4.5:1) in
// light and hsl(h 75% 74%) in dark, disc hsl(h 34% 88%) and hsl(h 55% 26%).

public enum PersonTint {
    /// The text contrast a tinted name must keep on the window and the card (WCAG 2 AA body text; DESIGN.md §3.4).
    public static let minNameContrast = 4.5

    /// What a person is keyed by: their account's member id when the Room knows them, else their lowercased name. A Duck is
    /// never keyed here (it keeps its Duck look).
    public static func id(forName name: String, in members: [FlockMember]) -> String {
        let hits = members.filter { PersonName.shown($0) == name }
        if hits.count == 1 { return hits[0].id }
        return "name:" + name.lowercased()
    }

    public static func hue(forId id: String) -> Double { PondTint.hue(for: id) }

    /// The name's colour for a person.
    public static func name(id: String, dark: Bool) -> PondTint.RGB { hsl(hue(forId: id), dark ? 0.75 : 0.62, dark ? 0.74 : 0.28) }

    /// The avatar disc's fill for a person (initials sit on it in `ink`).
    public static func disc(id: String, dark: Bool) -> PondTint.RGB { hsl(hue(forId: id), dark ? 0.55 : 0.34, dark ? 0.26 : 0.88) }

    static func hsl(_ hue: Double, _ s: Double, _ l: Double) -> PondTint.RGB {
        let c = (1 - abs(2 * l - 1)) * s
        let h = hue.truncatingRemainder(dividingBy: 360) / 60
        let x = c * (1 - abs(h.truncatingRemainder(dividingBy: 2) - 1)), m = l - c / 2
        let (r, g, b): (Double, Double, Double)
        switch Int(h) {
        case 0: (r, g, b) = (c, x, 0)
        case 1: (r, g, b) = (x, c, 0)
        case 2: (r, g, b) = (0, c, x)
        case 3: (r, g, b) = (0, x, c)
        case 4: (r, g, b) = (x, 0, c)
        default: (r, g, b) = (c, 0, x)
        }
        return PondTint.RGB(r: r + m, g: g + m, b: b + m)
    }
}

/// How a row's author looks: "You" with a small "you" tag for me, a person's own name otherwise; both tinted by id. A Duck has
/// no look here (it keeps its Duck avatar and name).
public struct RoomPersonLook: Sendable, Equatable {
    public var name: String
    public var tag: String?
    /// The stable id the tint comes from; nil for a Duck.
    public var tintId: String?

    public static func of(_ author: RoomMessageAuthor, members: [FlockMember]) -> RoomPersonLook {
        switch author.kind {
        case .me:
            let me = members.first(where: \.you)
            return RoomPersonLook(name: "You", tag: "you", tintId: me?.id ?? "name:you")
        case .person:
            return RoomPersonLook(name: author.name, tag: nil, tintId: PersonTint.id(forName: author.name, in: members))
        case .duck:
            return RoomPersonLook(name: author.name, tag: nil, tintId: nil)
        }
    }

    /// The same look for a row of the Duck thread panel (`who` is the panel's own word for the author). The panel resolves the
    /// owner through the same `of(_:members:)` as the Room, so one person is one tint on every surface.
    public static func of(panelWho who: DuckThreadPanelPlan.Who, name: String, members: [FlockMember]) -> RoomPersonLook {
        switch who {
        case .me: return of(.me, members: members)
        case .person: return of(.person(name), members: members)
        case .room: return RoomPersonLook(name: name.isEmpty ? "Room" : name, tag: nil, tintId: nil)
        case .duck: return RoomPersonLook(name: name, tag: nil, tintId: nil)
        }
    }
}
