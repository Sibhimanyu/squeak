import Foundation

/// The navigation state the app owns for ponds: the page each pond rests on (Dashboard or Room, for the session: a pond opens
/// on its Dashboard and what the person last picked holds until the app quits). It is the only place a pond's page is stored;
/// the strip's drawn position, the header's pill, the body, Esc, a deep link and the way back from a tab all read it.
///
/// The Duck, item and New duck parts of what a centre shows live with their owners (the location, the tab store); `centre`
/// is the one place they are joined with the page into a `PondCentre`, and `send` is the one place an event changes the page.
/// Pure, so the app's `Navigator` only carries out the effects.
public struct PondNavigation: Equatable, Sendable {
    public private(set) var pages: [String: PondPage] = [:]

    public init() {}

    /// The page `pond` rests on: the Dashboard until someone picks another.
    public func page(of pond: String) -> PondPage { pages[pond] ?? .dashboard }

    /// What `pond`'s centre shows, from its remembered page and the live Duck, item and New duck state.
    public func centre(pond: String, duck: String? = nil, item: TabItem? = nil, newDuck: Bool = false) -> PondCentre {
        PondCentre(page: page(of: pond), duck: duck, item: item, newDuck: newDuck)
    }

    /// Carries one event on `pond`: stores the page it lands on and returns the step (what else the caller carries out).
    /// `live` is what the pond's centre shows now; its page is replaced by the remembered one so a stale value can never win.
    public mutating func send(_ event: CentreEvent, pond: String, live: PondCentre) -> PondCentre.Step {
        let current = centre(pond: pond, duck: live.duck, item: live.item, newDuck: live.newDuck)
        let step = current.step(event)
        if let page = step.effects.page { pages[pond] = page }
        return step
    }
}
